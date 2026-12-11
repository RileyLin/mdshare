// The :::motion island: Remotion Player + the mdshare-cli video templates, running in the READER'S browser.
// Loaded lazily (blocks.js -> <mdshare-motion>) only on a page that has a :::motion block. It reads the
// page's live design tokens (CSS custom properties), lays the scene out for the container's real width,
// plays muted while visible, pauses offscreen, and shows the final frame (no animation) when motion is off.
// It receives text (the block's data) and parses it with the same strict builders as `mdshare-cli video`;
// React only ever draws the validated scene as SVG/text nodes: no HTML string is ever injected.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { Player, Thumbnail } from '@remotion/player';
import { SkinContext } from '../../mcp/video/src/skin-context.jsx';
import { readTokens } from '../../mcp/video/src/lib/tokens.js';
import { TEMPLATE_COMPONENTS } from '../../mcp/video/src/Templates.jsx';
import { buildMotionScene, transcript } from '../../mcp/video/src/lib/motion-spec.js';
import { setMeasurer } from '../../mcp/video/src/lib/text.js';

const VERSION = '1';

// Last-resort tokens if the page defines none (the block must still be readable, never blank).
const FALLBACK = { paper: 'Canvas', 'paper-2': 'Canvas', card: 'Canvas', ink: 'CanvasText', 'ink-2': 'CanvasText', 'ink-3': 'GrayText', 'ink-4': 'GrayText', line: 'GrayText', 'line-2': 'GrayText', accent: 'LinkText', 'accent-ink': 'LinkText', 'accent-soft': 'Canvas', ok: 'LinkText', bad: 'LinkText', radius: '8px', sans: 'system-ui, sans-serif', head: 'system-ui, sans-serif', mono: 'ui-monospace, monospace' };

function useLiveTokens(hostRef) {
  const read = useCallback(() => {
    const el = hostRef.current || document.documentElement;
    const t = readTokens(getComputedStyle(el));
    for (const k of Object.keys(FALLBACK)) if (!t[k]) t[k] = FALLBACK[k];
    // labels use the page's own body stack (the Chinese in the document's prose), not the display CJK serif the video's titles use
    t.fontBody = t.sans || FALLBACK.sans;
    if (!t.fontBody || t.fontBody.startsWith(',')) t.fontBody = FALLBACK.sans;
    if (!t.fontHead || t.fontHead.startsWith(',')) t.fontHead = FALLBACK.head;
    t.radiusPx = parseFloat(t.radius) || 8;
    return t;
  }, [hostRef]);
  const [tokens, setTokens] = useState(read);
  useEffect(() => {
    const again = () => setTokens((old) => { const n = read(); return JSON.stringify(n) === JSON.stringify(old) ? old : n; });
    again();
    const mo = new MutationObserver(again);
    const opts = { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-skin', 'data-shell', 'data-motif', 'data-color-field'] };
    mo.observe(document.documentElement, opts);
    if (document.body) mo.observe(document.body, opts);
    const fonts = document.fonts; if (fonts && fonts.addEventListener) fonts.addEventListener('loadingdone', again);
    return () => { mo.disconnect(); if (fonts && fonts.removeEventListener) fonts.removeEventListener('loadingdone', again); };
  }, [read]);
  return tokens;
}

// true = animate; false = show the final frame only (Motion switch off, the document's `motion: off`,
// prefers-reduced-motion). Read live: the reader can flip the switch while the page is open.
function readAnimate() {
  const html = document.documentElement;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  if (html.getAttribute('data-motion') === 'off') return false;
  if (!html.classList.contains('motion-ok')) return false;
  const lvl = window.MDShareMotionLevel && window.MDShareMotionLevel.resolve ? window.MDShareMotionLevel.resolve() : 'lively';
  return lvl !== 'off';
}
function useAnimate() {
  const [animate, setAnimate] = useState(readAnimate);
  useEffect(() => {
    const again = () => setAnimate(readAnimate());
    const mo = new MutationObserver(again);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-motion', 'data-motion-level'] });
    const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (mq && mq.addEventListener) mq.addEventListener('change', again);
    return () => { mo.disconnect(); if (mq && mq.removeEventListener) mq.removeEventListener('change', again); };
  }, []);
  return animate;
}

function useWidth(ref) {
  const [w, setW] = useState(() => (ref.current ? ref.current.clientWidth : 0));
  useEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const set = () => setW(el.clientWidth);
    set();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(set); ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

const SceneView = ({ scene, imageUrl }) => {
  const T = TEMPLATE_COMPONENTS[scene.template];
  return <T scene={scene} imageDataUrl={imageUrl} />;
};

// A calm, readable fallback: one friendly line (never a URL, a stack or a retry count), then the data in a form a person can read.
// Spec errors (SpecError / YAMLError / TOO_LARGE) carry a useful, safe message; anything else is described, not quoted.
const SAFE = (e) => !!e && (e.code === 'SPEC' || e.code === 'TOO_LARGE');
const REASON = { image: "The picture for this animation isn't available right now.", draw: 'Something went wrong while drawing it.', data: 'The data could not be read.' };
const Fallback = ({ message, body, lines }) => (
  <div className="mds-motion-fallback" role="note">
    <p><strong>This animation could not be drawn here.</strong> {message}</p>
    {lines && lines.length ? <ol className="mds-motion-fb-list">{lines.map((l, i) => <li key={i}>{l}</li>)}</ol> : body ? <pre><code>{body}</code></pre> : null}
  </div>
);

// Measure text with the page's real fonts (canvas), so boxes fit the glyphs the reader sees; Node uses a heuristic.
let measureCtx = null;
function installMeasurer(tokens) {
  if (!measureCtx) { const c = document.createElement('canvas'); measureCtx = c.getContext('2d'); }
  const fam = { body: tokens.fontBody, head: tokens.fontHead, mono: tokens.fontMono };
  setMeasurer((text, size, weight, role) => { measureCtx.font = `${weight || 500} ${size}px ${fam[role] || fam.body}`; return measureCtx.measureText(text).width; });
}
// Wait (briefly) until the fonts this text needs are loaded, so the first layout is measured with the real glyphs.
function useFontsEpoch(tokens, text) {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    let alive = true; const fonts = document.fonts; if (!fonts || !fonts.load) { setEpoch(1); return undefined; }
    const sample = String(text).slice(0, 600);
    const loads = [];
    for (const [fam, w] of [[tokens.fontBody, 500], [tokens.fontBody, 600], [tokens.fontHead, 600], [tokens.fontHead, 700]]) loads.push(fonts.load(`${w} 16px ${fam}`, sample).catch(() => []));
    // First layout after at most 250 ms (the page has usually loaded these glyphs already); re-measured once the fonts really arrive.
    const all = Promise.all(loads);
    Promise.race([all, new Promise((r) => setTimeout(r, 250))]).then(() => { if (alive) setEpoch((e) => e + 1); });
    all.then(() => { if (alive) setEpoch((e) => e + 1); });
    return () => { alive = false; };
  }, [tokens.fontBody, tokens.fontHead, text]);
  return epoch;
}
// 'loading' | 'ok' | 'error' for a picture, decided BEFORE the Player mounts, so a missing image never reaches Remotion's error path.
function useImageStatus(url) {
  const [st, setSt] = useState(url ? 'loading' : 'ok');
  useEffect(() => {
    if (!url) { setSt('ok'); return undefined; }
    let alive = true; setSt('loading');
    const im = new Image(); im.onload = () => alive && setSt('ok'); im.onerror = () => alive && setSt('error'); im.src = url;
    return () => { alive = false; im.onload = im.onerror = null; };
  }, [url]);
  return st;
}

function MotionBlock({ host, template, body, ttff0 }) {
  const stageRef = useRef(null);
  const playerRef = useRef(null);
  const tokens = useLiveTokens(host.current ? host : stageRef);
  const animate = useAnimate();
  const rawW = useWidth(stageRef);
  const w = Math.max(280, Math.min(1280, Math.round(rawW / 4) * 4)); // the scene is laid out for the real width, in real pixels
  const epoch = useFontsEpoch(tokens, body);
  const built = useMemo(() => {
    if (!rawW || !epoch) return null;
    installMeasurer(tokens);
    try { return buildMotionScene(template, body, w); } catch (e) { return { error: SAFE(e) ? String(e.message).slice(0, 300) : REASON.data }; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template, body, w, epoch, tokens.fontBody, tokens.fontHead, tokens.fontMono]);
  const imageUrl = built && built.imageId ? `/api/media/${built.imageId}` : '';
  const imageStatus = useImageStatus(imageUrl);
  const state = (s) => { host.current && host.current.setAttribute('data-state', s); };
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const flags = useRef({ visible: false, userPaused: false, ended: false, ready: false });

  const scene = built && built.scene;
  const sync = useCallback(() => {
    const p = playerRef.current; const f = flags.current;
    if (!p || !f.ready) return; // the Player must have mounted and painted once before it is told to play
    if (f.visible && !f.userPaused && !f.ended) p.play(); else if (!f.visible && p.isPlaying()) p.pause();
  }, []);

  // play/pause/ended events -> state + host attribute (the e2e and the CSS read data-state)
  useEffect(() => {
    const p = playerRef.current; if (!p || !animate || !scene) return undefined;
    const onPlay = () => { setPlaying(true); setEnded(false); flags.current.ended = false; state('playing'); };
    const onPause = () => { setPlaying(false); if (!flags.current.ended) state('paused'); };
    const onEnded = () => { setPlaying(false); setEnded(true); flags.current.ended = true; state('ended'); };
    // Never trust a missed 'play' event: while frames are advancing the block says so.
    const onFrame = (e) => {
      if (host.current) host.current.setAttribute('data-frame', String(e && e.detail ? e.detail.frame : p.getCurrentFrame()));
      if (!flags.current.ended && p.isPlaying() && host.current && host.current.getAttribute('data-state') !== 'playing') onPlay();
    };
    p.addEventListener('play', onPlay); p.addEventListener('pause', onPause); p.addEventListener('ended', onEnded); p.addEventListener('frameupdate', onFrame);
    // sync() can run (IO callback) before these listeners exist and start the Player: read the truth, never rely on having seen the event
    setPlaying(p.isPlaying());
    state(p.isPlaying() ? 'playing' : flags.current.ended ? 'ended' : 'paused');
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => { raf2 = requestAnimationFrame(() => { flags.current.ready = true; sync(); }); });
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); flags.current.ready = false; p.removeEventListener('play', onPlay); p.removeEventListener('pause', onPause); p.removeEventListener('ended', onEnded); p.removeEventListener('frameupdate', onFrame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate, !!scene && imageStatus === 'ok', sync]);

  // visible >= 35% -> play; offscreen -> pause
  useEffect(() => {
    const el = stageRef.current; if (!el || typeof IntersectionObserver === 'undefined') { flags.current.visible = true; sync(); return undefined; }
    const io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      flags.current.visible = e.isIntersecting && e.intersectionRatio >= 0.35;
      sync();
    }, { threshold: [0, 0.35, 0.6, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, [sync, animate, !!scene && imageStatus === 'ok']);

  // first frame painted -> data-ttff (ms since the host started loading the island)
  useEffect(() => {
    if (!scene || imageStatus !== 'ok' || !host.current || host.current.hasAttribute('data-ttff')) return undefined;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => {
      if (host.current && !host.current.hasAttribute('data-ttff')) host.current.setAttribute('data-ttff', String(Math.round(performance.now() - ttff0)));
    }));
    return () => cancelAnimationFrame(id);
  }, [!!scene && imageStatus === 'ok', ttff0, host]);

  useEffect(() => { if (built && built.error) state('error'); else if (scene && imageStatus === 'error') state('error'); else if (scene && imageStatus === 'ok' && !animate) state('static'); });

  const toggle = () => {
    const p = playerRef.current; if (!p) return;
    const f = flags.current;
    if (f.ended) { f.userPaused = false; f.ended = false; p.seekTo(0); p.play(); return; }
    if (p.isPlaying()) { f.userPaused = true; p.pause(); } else { f.userPaused = false; p.play(); }
  };
  const replay = () => { const p = playerRef.current; if (!p) return; const f = flags.current; f.userPaused = false; f.ended = false; p.seekTo(0); p.play(); };

  const ctlHost = host.current ? host.current.querySelector(':scope > .mds-motion-foot .mds-motion-ctl') : null;
  let inner = null;
  if (built && built.error) inner = <Fallback message={built.error} body={body} />;
  else if (scene && imageStatus === 'error') inner = <Fallback message={REASON.image} lines={transcript(scene)} />;
  else if (scene && imageStatus === 'ok') {
    const common = { component: SceneView, inputProps: { scene, imageUrl }, durationInFrames: scene.durationInFrames, fps: scene.fps, compositionWidth: scene.width, compositionHeight: scene.height, style: { width: '100%', display: 'block' }, errorFallback: () => <Fallback message={REASON.draw} lines={transcript(scene)} /> };
    const controls = animate ? (
      <div className="mds-motion-controls">
        <button type="button" className="mds-motion-btn" data-act={ended ? 'replay' : playing ? 'pause' : 'play'} onClick={toggle} aria-label={ended ? 'Replay animation' : playing ? 'Pause animation' : 'Play animation'}><i aria-hidden="true" />{ended ? 'Replay' : playing ? 'Pause' : 'Play'}</button>
        {!ended && <button type="button" className="mds-motion-btn" data-act="restart" onClick={replay} aria-label="Restart animation"><i aria-hidden="true" />Restart</button>}
      </div>
    ) : null;
    inner = (
      <>
        {animate ? (
          <div className="mds-motion-stage-inner" onClick={toggle}>
            <Player ref={playerRef} {...common} controls={false} clickToPlay={false} loop={false} moveToBeginningWhenEnded={false} autoPlay={false} numberOfSharedAudioTags={0} initiallyMuted acknowledgeRemotionLicense />
          </div>
        ) : (
          <div className="mds-motion-stage-inner mds-motion-static"><Thumbnail {...common} frameToDisplay={Math.min(scene.durationInFrames - 1, scene.posterFrame || scene.durationInFrames - 1)} /></div>
        )}
        {controls && (ctlHost ? createPortal(controls, ctlHost) : controls)}
        <ol className="mds-motion-sr">{transcript(scene).map((l, i) => <li key={i}>{l}</li>)}</ol>
      </>
    );
  }
  return (
    <SkinContext.Provider value={tokens}>
      <div className="mds-motion-stage" ref={stageRef}>{inner}</div>
    </SkinContext.Provider>
  );
}

window.MDShareMotionIsland = {
  version: VERSION,
  // host: the <mdshare-motion> element; mountEl: where to render; opts: { template, body }
  mount(host, mountEl, opts) {
    const root = createRoot(mountEl);
    const hostRef = { current: host };
    root.render(<MotionBlock host={hostRef} template={opts.template} body={opts.body} ttff0={opts.t0 || 0} />);
    return { unmount() { root.unmount(); } };
  },
};
