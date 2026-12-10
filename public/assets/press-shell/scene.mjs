/* global window, document, requestAnimationFrame, cancelAnimationFrame, IntersectionObserver, ResizeObserver -- a browser ES module; eslint only gives browser globals to public .js scripts */
// public/assets/press-shell/scene.mjs — the press shell's WebGL layer (press-full-2026-12-10, P1).
// Loaded ONLY by shell.js's dynamic import(), and only when the press shell is on, WebGL2 works
// and motion is allowed. One transparent canvas over the DOM painting; real 3D books (thickness
// from the document's length, a spine with its title, an iridescent foil on the cover).
//
// Rules (from the stripe.press teardown, re-implemented here, nothing copied):
//  - ONE focus scalar `f` drives every book's transform on the shelf (pose(i - f)); it follows
//    the scroll target with exponential damping: f += (target - f) * (1 - exp(-dt * k)).
//  - Render on demand: the rAF loop runs only while something moves, then stops; it never runs
//    while the tab is hidden or the stage is off-screen.
//  - Scroll never touches the DOM from here; shell.js gets onFrame(f) and moves its marquee by
//    transform only.
import {
  WebGLRenderer, Scene, PerspectiveCamera, BoxGeometry, PlaneGeometry, Mesh, MeshBasicMaterial,
  ShaderMaterial, CanvasTexture, Group, Raycaster, Vector2, LinearFilter, LinearMipmapLinearFilter,
} from '/vendor/three-press-0.169.0.min.js';

const FOV = 30, CAM_Z = 6, BOOK_S = 1.3; // book page: the book is ~61% of the stage height
const TAN = Math.tan((FOV / 2) * Math.PI / 180);
const POSE_BOOK = { rx: -0.16, ry: 0.56, rz: 0.14 };
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const VERT = `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`;
const FRAG = `uniform sampler2D map; uniform sampler2D foilMap; uniform float foil; uniform float opacity; uniform float shift;
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){
  vec3 N = normalize(vN), V = normalize(vV), L = normalize(vec3(-0.45, 0.55, 0.8));
  vec3 base = texture2D(map, vUv).rgb;
  float ndl = max(dot(N, L), 0.0);
  vec3 col = base * (0.6 + 0.5 * ndl);
  float spec = pow(max(dot(N, normalize(L + V)), 0.0), 48.0);
  float m = foil * texture2D(foilMap, vUv).r;
  float fres = 1.0 - max(dot(N, V), 0.0);
  vec3 irid = 0.5 + 0.5 * cos(6.2832 * (vec3(0.0, 0.33, 0.67) + fres * 1.4 + vUv.y * 0.9 - vUv.x * 0.5 + shift));
  vec3 fc = base * (0.62 + 0.55 * irid) * (0.7 + 0.5 * ndl) + spec * 0.55 * irid;
  col = mix(col, fc, m) + spec * 0.06;
  gl_FragColor = vec4(col, opacity);
}`;

function solidTexture(hex) {
  const c = document.createElement('canvas'); c.width = c.height = 4;
  const g = c.getContext('2d'); g.fillStyle = hex; g.fillRect(0, 0, 4, 4);
  return new CanvasTexture(c);
}
let PAGES = null;
function pagesTexture() {
  if (PAGES) return PAGES;
  const c = document.createElement('canvas'); c.width = 64; c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#efe9dc'; g.fillRect(0, 0, 64, 256);
  for (let x = 0; x < 64; x += 2) { g.fillStyle = x % 4 ? 'rgba(120,105,80,.10)' : 'rgba(120,105,80,.18)'; g.fillRect(x, 0, 1, 256); }
  PAGES = new CanvasTexture(c);
  return PAGES;
}
function shadowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  r.addColorStop(0, 'rgba(20,18,14,.42)'); r.addColorStop(1, 'rgba(20,18,14,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}
function mat(map, foilMap, foil) {
  return new ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, transparent: false,
    uniforms: { map: { value: map }, foilMap: { value: foilMap || map }, foil: { value: foil ? 1 : 0 }, opacity: { value: 1 }, shift: { value: 0 } },
  });
}
// Thickness ∝ length: 0.08 (a note) .. 0.36 (a long report), in units where the cover is 1 x 1.5.
export function thickness(chars) { return clamp(0.08 + (Number(chars) || 0) / 60000 * 0.28, 0.08, 0.36); }

function makeBook(book, jacketHex) {
  const depth = thickness(book.chars);
  const jacket = solidTexture(jacketHex), pages = pagesTexture();
  const mats = [mat(pages), mat(jacket), mat(pages), mat(pages), mat(jacket, null, 0), mat(jacket)];
  const mesh = new Mesh(new BoxGeometry(1, 1.5, depth), mats);
  const g = new Group(); g.add(mesh);
  g.userData = { mesh, mats, depth, loaded: false, requested: false };
  return g;
}
function applyCover(g, cv) {
  const tex = (c) => { const t = new CanvasTexture(c); t.anisotropy = 4; t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter; return t; };
  const m = g.userData.mats;
  m[4].uniforms.map.value = tex(cv.front); m[4].uniforms.foilMap.value = tex(cv.mask); m[4].uniforms.foil.value = 1;
  m[1].uniforms.map.value = tex(cv.spine);
  m[5].uniforms.map.value = solidTexture(cv.jacket[0]);
  g.userData.loaded = true;
}
function setOpacity(g, o) {
  for (const m of g.userData.mats) { m.uniforms.opacity.value = o; const tr = o < 0.999; if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; } }
  g.visible = o > 0.002;
}

function baseRenderer(canvas, mobile) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: !mobile, powerPreference: mobile ? 'low-power' : 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));
  renderer.setClearColor(0x000000, 0);
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 60);
  camera.position.set(0, 0, CAM_Z);
  const scene = new Scene();
  function size() {
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    return { w, h };
  }
  return { renderer, camera, scene, size };
}
// Shared loop: render on demand, pause when hidden/off-screen.
function loop(step, stageEl) {
  let raf = 0, last = 0, onScreen = true;
  function frame(now) {
    raf = 0;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60; last = now;
    if (step(dt, now)) wake(); else last = 0;
  }
  function wake() { if (!raf && !document.hidden && onScreen) raf = requestAnimationFrame(frame); }
  document.addEventListener('visibilitychange', () => { if (document.hidden && raf) { cancelAnimationFrame(raf); raf = 0; last = 0; } else wake(); });
  if ('IntersectionObserver' in window && stageEl) new IntersectionObserver((es) => { onScreen = es[0].isIntersecting; if (onScreen) wake(); }).observe(stageEl);
  return wake;
}
function shadowFor(scene) {
  const s = new Mesh(new PlaneGeometry(1.6, 0.5), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
  s.rotation.x = -Math.PI / 2; scene.add(s); return s;
}
function pointer(canvas, onMove) {
  const p = { x: 0, y: 0, tx: 0, ty: 0 };
  canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); p.tx = ((e.clientX - r.left) / r.width) * 2 - 1; p.ty = ((e.clientY - r.top) / r.height) * 2 - 1; onMove(e); });
  canvas.addEventListener('pointerleave', () => { p.tx = 0; p.ty = 0; onMove(); });
  return p;
}

// ---------------- Shelf ----------------
export function mountShelf({ canvas, books, coverFor, start = 0, mobile, handoff, target, onFrame, onPick }) {
  const { renderer, camera, scene, size } = baseRenderer(canvas, mobile);
  const stageEl = canvas.parentElement;
  const G = mobile ? 1.05 : 1.45, S = mobile ? 0.3 : 0.4, B = mobile ? 1.0 : 1.12, RANGE = mobile ? 3 : 6;
  const groups = books.map((b) => { const g = makeBook(b, (window.MDSPress && window.MDSPress.JACKETS[window.MDSPress.hash(b.id) % window.MDSPress.JACKETS.length][0]) || '#333'); scene.add(g); return g; });
  const shadow = shadowFor(scene);
  let f = start, vw = size(), fly = null, arrive = handoff ? { t: 0, rect: handoff } : null;
  const ptr = pointer(canvas, (e) => { if (e) hover(e); wake(); });
  const ray = new Raycaster(), v2 = new Vector2();
  function hit(e) {
    const r = canvas.getBoundingClientRect(); v2.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v2, camera);
    const hits = ray.intersectObjects(groups.filter((g) => g.visible).map((g) => g.userData.mesh), false);
    return hits.length ? groups.findIndex((g) => g.userData.mesh === hits[0].object) : -1;
  }
  function hover(e) { canvas.style.cursor = hit(e) >= 0 ? 'pointer' : ''; }
  canvas.addEventListener('click', (e) => { if (fly) return; const i = hit(e); if (i >= 0) onPick(i); });

  function pose(dx) {
    const a = Math.abs(dx), s = Math.sign(dx), near = a < 1;
    return {
      x: s * (near ? a * G : G + (a - 1) * S), y: 0.02, z: near ? (1 - a) * 0.6 : 0,
      rx: near ? lerp(-0.14, -0.06, a) : -0.06, ry: near ? lerp(0.5, 1.22, a) : 1.22, rz: near ? 0.1 * (1 - a) : 0,
      s: B * (near ? 1 - 0.2 * a : 0.8),
    };
  }
  // Viewport rect (book page stage) -> a pose in this canvas's world at depth z=0.
  function rectPose(rect) {
    const cr = canvas.getBoundingClientRect(), H = cr.height || 1;
    const upp = (2 * TAN * CAM_Z) / H;
    return { x: (rect.x + rect.w / 2 - (cr.left + cr.width / 2)) * upp, y: -(rect.y + rect.h / 2 - (cr.top + cr.height / 2)) * upp, z: 0, rx: POSE_BOOK.rx, ry: POSE_BOOK.ry, rz: POSE_BOOK.rz, s: BOOK_S * (rect.h / H) };
  }
  function clipTo(rect, t) {
    if (!stageEl) return;
    if (!rect || t <= 0) { stageEl.style.clipPath = ''; return; }
    const r = stageEl.getBoundingClientRect();
    const ins = [rect.y - r.top, r.right - (rect.x + rect.w), r.bottom - (rect.y + rect.h), rect.x - r.left].map((v) => Math.max(0, v * t).toFixed(1) + 'px');
    stageEl.style.clipPath = `inset(${ins.join(' ')} round 4px)`;
  }
  function place(g, p) { g.position.set(p.x, p.y, p.z); g.rotation.set(p.rx, p.ry, p.rz); g.scale.setScalar(p.s); }
  function mix(a, b, t) { const o = {}; for (const k in a) o[k] = lerp(a[k], b[k], t); return o; }
  function request(i) {
    const g = groups[i]; if (!g || g.userData.requested) return;
    g.userData.requested = true;
    coverFor(books[i]).then((cv) => { applyCover(g, cv); wake(); }).catch(() => {});
  }

  const wake = loop((dt) => {
    let moving = false;
    if (!fly) {
      const tgt = clamp(target(), 0, books.length - 1);
      f += (tgt - f) * (1 - Math.exp(-dt * 7));
      if (Math.abs(tgt - f) < 0.0005) f = tgt; else moving = true;
    }
    ptr.x += (ptr.tx - ptr.x) * (1 - Math.exp(-dt * 6)); ptr.y += (ptr.ty - ptr.y) * (1 - Math.exp(-dt * 6));
    if (Math.abs(ptr.tx - ptr.x) + Math.abs(ptr.ty - ptr.y) > 0.001) moving = true;
    const fi = Math.round(f);
    for (let i = Math.max(0, fi - RANGE); i <= Math.min(books.length - 1, fi + RANGE); i++) request(i);
    let ft = 1, arrT = 1;
    if (fly) { fly.t = Math.min(1, fly.t + dt / 0.7); ft = easeInOut(fly.t); moving = true; }
    if (arrive) { arrive.t = Math.min(1, arrive.t + dt / 0.75); arrT = easeInOut(arrive.t); moving = true; clipTo(arrive.rect, 1 - arrT); if (arrive.t >= 1) { arrive = null; clipTo(null, 0); } }
    groups.forEach((g, i) => {
      const dx = i - f;
      if (Math.abs(dx) > RANGE + 3 && !(fly && fly.i === i)) { g.visible = false; return; }
      g.visible = true;
      let p = pose(dx);
      if (Math.abs(dx) < 1) { p.ry += ptr.x * 0.18 * (1 - Math.abs(dx)); p.rx += ptr.y * 0.08 * (1 - Math.abs(dx)); }
      if (arrive && i === Math.round(f)) p = mix(rectPose(arrive.rect), p, arrT);
      if (arrive && i !== Math.round(f)) setOpacity(g, arrT);
      if (fly) {
        if (i === fly.i) p = mix(fly.from, fly.to, ft);
        else setOpacity(g, 1 - ft);
      } else if (!arrive && g.userData.mats[0].uniforms.opacity.value < 1) setOpacity(g, 1);
      place(g, p);
      g.userData.mats[4].uniforms.shift.value = p.ry * 0.35;
    });
    const fg = groups[fly ? fly.i : fi];
    if (fg) { shadow.position.set(fg.position.x, -1.12 * fg.scale.y, fg.position.z); shadow.scale.setScalar(fg.scale.x); shadow.material.opacity = fly ? 1 - ft : 1; }
    if (fly) clipTo(fly.rect, ft);
    renderer.render(scene, camera);
    onFrame(fly ? fly.i : f);
    if (fly && fly.t >= 1) { const done = fly.done; setTimeout(done, 30); return false; }
    return moving;
  }, stageEl);

  new ResizeObserver(() => { vw = size(); wake(); }).observe(canvas);
  wake();
  return {
    wake,
    focus: () => f,
    flyOut(i, rect) {
      return new Promise((resolve) => {
        const g = groups[i];
        const from = { x: g.position.x, y: g.position.y, z: g.position.z, rx: g.rotation.x, ry: g.rotation.y, rz: g.rotation.z, s: g.scale.x };
        fly = { i, t: 0, from, to: rectPose(rect), rect, done: resolve };
        wake();
      });
    },
    _debug: () => ({ f, n: books.length, vw, loaded: groups.filter((g) => g.userData.loaded).length }),
  };
}

// ---------------- Book page ----------------
export function mountBook({ canvas, book, coverFor, mobile, arrived, scroll, onFirstFrame }) {
  const { renderer, camera, scene, size } = baseRenderer(canvas, mobile);
  const stageEl = canvas.parentElement;
  const j = window.MDSPress ? window.MDSPress.JACKETS[window.MDSPress.hash(book.id) % window.MDSPress.JACKETS.length][0] : '#333';
  const g = makeBook(book, j); scene.add(g);
  const shadow = shadowFor(scene);
  let intro = arrived ? null : { t: 0 }, out = null, first = true, ready = false, sp = scroll();
  const ptr = pointer(canvas, () => wake());
  coverFor(book).then((cv) => { applyCover(g, cv); ready = true; wake(); }).catch(() => { ready = true; wake(); });
  size();
  const wake = loop((dt) => {
    if (!ready) return false;
    let moving = false;
    const tgt = scroll();
    sp += (tgt - sp) * (1 - Math.exp(-dt * 6)); if (Math.abs(tgt - sp) > 0.0005) moving = true;
    ptr.x += (ptr.tx - ptr.x) * (1 - Math.exp(-dt * 6)); ptr.y += (ptr.ty - ptr.y) * (1 - Math.exp(-dt * 6));
    if (Math.abs(ptr.tx - ptr.x) + Math.abs(ptr.ty - ptr.y) > 0.001) moving = true;
    let rx = POSE_BOOK.rx + sp * 0.12 + ptr.y * 0.08, ry = POSE_BOOK.ry - sp * 0.8 + ptr.x * 0.2, rz = POSE_BOOK.rz, s = BOOK_S, y = 0, o = 1;
    if (intro) { intro.t = Math.min(1, intro.t + dt / 0.95); const t = easeInOut(intro.t); ry = lerp(1.25, ry, t); y = lerp(-0.35, 0, t); s = lerp(BOOK_S * 0.9, s, t); o = Math.min(1, intro.t * 2.5); moving = true; if (intro.t >= 1) intro = null; }
    if (out) { out.t = Math.min(1, out.t + dt / 0.38); const t = easeInOut(out.t); ry = lerp(ry, 0.38, t); s = lerp(s, BOOK_S * 0.94, t); moving = true; }
    g.position.set(0, y, 0); g.rotation.set(rx, ry, rz); g.scale.setScalar(s); setOpacity(g, o);
    g.userData.mats[4].uniforms.shift.value = ry * 0.35 + sp * 0.6;
    shadow.position.set(0, -1.12 * s + y * 0.3, 0); shadow.scale.setScalar(s); shadow.material.opacity = o;
    renderer.render(scene, camera);
    if (first) { first = false; onFirstFrame && onFirstFrame(); }
    if (out && out.t >= 1) { const done = out.done; out = null; setTimeout(done, 20); return false; }
    return moving;
  }, stageEl);
  new ResizeObserver(() => { size(); wake(); }).observe(canvas);
  wake();
  return {
    wake,
    flyOut() { return new Promise((resolve) => { out = { t: 0, done: resolve }; wake(); }); },
    _debug: () => ({ sp, ready }),
  };
}
