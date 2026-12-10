// api/_lib/media-sniff.js — pure-JS byte-level inspection of uploaded media. No library, no
// native deps (sharp/ffmpeg are not available in a Vercel function without a custom build step);
// every check here reads only well-known, fixed-offset or short, bounded-walk container
// structure — "cheap" in the sense CLAUDE.md / the task asked for. Never trusts the claimed
// Content-Type or file extension: everything is decided from the real bytes (ADVERSARIAL.md
// "content-type spoofing").
//
// Allowlist: png, jpeg, webp, gif (images) and mp4 (h264 video track only), webm (vp8/vp9 video
// track only) — SVG and any HTML-capable type are never accepted (a stored SVG is a documented,
// deliberately *separate* sandboxed-sanitised path for diagrams only, api/_lib/svg-sanitize.js;
// media uploads never go through it and must never alias into it).
export const ALLOWED_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'];

function readUInt32BE(buf, off) { return buf.length >= off + 4 ? buf.readUInt32BE(off) : null; }
function readUInt16BE(buf, off) { return buf.length >= off + 2 ? buf.readUInt16BE(off) : null; }

// ---------- PNG ----------
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function sniffPng(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
  // IHDR is always the first chunk, at a fixed offset: length(4) 'IHDR'(4) width(4) height(4) ...
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// ---------- GIF ----------
function sniffGif(buf) {
  if (buf.length < 10) return null;
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  return { mime: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

// ---------- JPEG ----------
// Walks JFIF/EXIF markers for the first SOFn (start of frame) segment, which carries the real
// pixel dimensions (big-endian height then width, 1 byte each precision before them).
function sniffJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  for (let guard = 0; guard < 2000 && off + 4 <= buf.length; guard++) {
    if (buf[off] !== 0xff) { off++; continue; } // resync on padding 0xFF bytes
    const marker = buf[off + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; } // no-length markers
    if (marker === 0xd9) break; // EOI
    const len = readUInt16BE(buf, off + 2);
    if (len === null || len < 2) return null;
    if (SOF.has(marker)) {
      if (off + 9 > buf.length) return null;
      return { mime: 'image/jpeg', height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    }
    if (marker === 0xda) break; // SOS: image data follows, no more markers worth reading
    off += 2 + len;
  }
  return null;
}

// Strips EXIF (APP1, marker 0xFFE1, payload starting "Exif\0\0") segments — this is where GPS
// (GPSInfo IFD) and other EXIF fields live. ICC profile (APP2) and JFIF (APP0) are left alone —
// they carry no location/personal data and removing them can shift colour rendering. Returns a
// new Buffer; on anything unparseable, returns the ORIGINAL buffer unchanged (never corrupts the
// image rather than fail to strip — the caller treats stripping as best-effort hardening, not a
// correctness requirement of the upload itself).
export function stripJpegExif(buf) {
  try {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
    const out = [buf.subarray(0, 2)];
    let off = 2;
    for (let guard = 0; guard < 2000 && off + 4 <= buf.length; guard++) {
      if (buf[off] !== 0xff) { out.push(buf.subarray(off, off + 1)); off++; continue; }
      const marker = buf[off + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(buf.subarray(off, off + 2)); off += 2; continue; }
      if (marker === 0xd9) { out.push(buf.subarray(off)); off = buf.length; break; }
      const len = readUInt16BE(buf, off + 2);
      if (len === null || len < 2) { out.push(buf.subarray(off)); off = buf.length; break; } // malformed: keep the rest verbatim
      const segment = buf.subarray(off, off + 2 + len);
      const isExif = marker === 0xe1 && segment.length >= 10 && segment.toString('ascii', 4, 10) === 'Exif\u0000\u0000';
      if (!isExif) out.push(segment);
      off += 2 + len;
      if (marker === 0xda) { out.push(buf.subarray(off)); off = buf.length; break; } // SOS: copy the rest (image data) verbatim
    }
    if (off < buf.length) out.push(buf.subarray(off));
    return Buffer.concat(out);
  } catch {
    return buf;
  }
}

// ---------- WEBP ----------
function sniffWebp(buf) {
  if (buf.length < 30 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { mime: 'image/webp', width: 1 + (buf.readUIntLE(24, 3) & 0xffffff), height: 1 + (buf.readUIntLE(27, 3) & 0xffffff) };
  if (chunk === 'VP8 ') {
    // Simple lossy: dims at a fixed offset inside the VP8 bitstream header (14-bit, with a 2-bit
    // scale prefix we discard); see RFC 6386 section 9.1 for the byte layout this reads.
    if (buf.length < 30) return null;
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    return w && h ? { mime: 'image/webp', width: w, height: h } : null;
  }
  if (chunk === 'VP8L') {
    if (buf.length < 25 || buf[20] !== 0x2f) return null; // lossless signature byte
    const bits = buf.readUInt32LE(21);
    return { mime: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

// ---------- MP4 (ISO BMFF) ----------
// A bounded box walker: reads only box headers (8 or 16 bytes) plus, for 'moov' (always small —
// metadata, never the media samples in 'mdat'), its full contents — never the whole file. Caps
// both the number of boxes visited and recursion depth so a malformed/adversarial container can't
// spin this into a long loop (ADVERSARIAL.md "oversized uploads" also covers CPU, not just bytes).
const MAX_BOXES = 5000;
function walkBoxes(buf, start, end, depth, visit, counter) {
  let off = start;
  while (off + 8 <= end) {
    if (counter.n++ > MAX_BOXES) return;
    let size = readUInt32BE(buf, off);
    const type = buf.toString('ascii', off + 4, off + 8);
    let headerLen = 8;
    if (size === 1) { // 64-bit size follows
      if (off + 16 > end) return;
      const hi = readUInt32BE(buf, off + 8), lo = readUInt32BE(buf, off + 12);
      size = hi * 2 ** 32 + lo;
      headerLen = 16;
    } else if (size === 0) {
      size = end - off; // "extends to EOF" — only meaningful for the outermost box; stop here.
    }
    if (!Number.isSafeInteger(size) || size < headerLen || off + size > end) return;
    visit({ type, start: off, headerLen, end: off + size, depth });
    off += size;
  }
}
const CONTAINER_BOXES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);
function sniffMp4(buf) {
  if (buf.length < 12 || buf.toString('ascii', 4, 8) !== 'ftyp') return null;
  let moov = null;
  const counter = { n: 0 };
  walkBoxes(buf, 0, buf.length, 0, (box) => {
    if (box.depth === 0 && box.type === 'moov') moov = box;
  }, counter);
  if (!moov) return null; // a real MP4's metadata (moov) is always present; mdat alone is not a playable file
  let mvhd = null;
  let videoCodec = null;
  let width = null, height = null;
  const seen = { n: 0 };
  (function recurse(start, end, depth) {
    walkBoxes(buf, start, end, depth, (box) => {
      if (box.type === 'mvhd' && !mvhd) mvhd = box;
      if (box.type === 'stsd' && box.end - box.start - box.headerLen >= 16) {
        // stsd: version(1) flags(3) entry_count(4) then sample entries; the first entry's 4-byte
        // fourcc at a fixed offset names the codec (avc1/avc3 = H.264; hvc1/hev1 = HEVC; vp09/av01
        // = other). Only the FIRST entry matters (the allowlist is "this track's primary codec").
        const entryOff = box.start + box.headerLen + 8;
        if (entryOff + 4 <= box.end) videoCodec = buf.toString('ascii', entryOff + 4, entryOff + 8);
        if (entryOff + 36 <= box.end) { width = readUInt16BE(buf, entryOff + 32); height = readUInt16BE(buf, entryOff + 34); }
      }
      if (CONTAINER_BOXES.has(box.type) && depth < 8) recurse(box.start + box.headerLen, box.end, depth + 1);
    }, seen);
  }(moov.start + moov.headerLen, moov.end, 1));
  if (videoCodec !== 'avc1' && videoCodec !== 'avc3') return null; // h264-only, per the task's own allowlist
  let durationMs = null;
  if (mvhd && mvhd.end - mvhd.start - mvhd.headerLen >= 20) {
    const base = mvhd.start + mvhd.headerLen;
    const version = buf[base];
    const timescale = version === 1 ? readUInt32BE(buf, base + 20) : readUInt32BE(buf, base + 12);
    const duration = version === 1 ? Number(buf.readBigUInt64BE(base + 24)) : readUInt32BE(buf, base + 16);
    if (timescale) durationMs = Math.round((duration / timescale) * 1000);
  }
  return { mime: 'video/mp4', width: width || null, height: height || null, durationMs };
}

// ---------- WEBM (EBML/Matroska subset) ----------
// Container-identity check only (EBML header + "webm" DocType) plus a codec-id scan for the
// allowlisted video codecs (VP8/VP9) — a full Matroska parse (for duration/dimensions) is not
// "cheap" in pure JS, so this intentionally stops at "is this really a webm with a VPx video
// track", and leaves width/height/duration null (documented limitation, same posture the task's
// own EXIF-stripping escape clause allows: "if not, document it").
const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
function sniffWebm(buf) {
  if (buf.length < 64 || !buf.subarray(0, 4).equals(EBML_MAGIC)) return null;
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
  if (!head.includes('webm')) return null;
  const scan = buf.subarray(0, Math.min(buf.length, 262144)).toString('latin1');
  if (!/V_VP0?8|V_VP0?9/.test(scan)) return null;
  return { mime: 'video/webm', width: null, height: null, durationMs: null };
}

// The one entry point api/_lib/media.js calls at finalize: real bytes in, a verdict out.
// `declaredMime` is ignored for the decision (ADVERSARIAL.md "content-type spoofing") — it's
// only compared afterwards, for a diagnostic message.
export function sniffMedia(buffer) {
  const sniffers = [sniffPng, sniffGif, sniffJpeg, sniffWebp, sniffMp4, sniffWebm];
  for (const fn of sniffers) {
    let result;
    try { result = fn(buffer); } catch { result = null; }
    if (result) return result;
  }
  return null;
}
