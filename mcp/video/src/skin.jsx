import React, { createContext, useContext, useEffect, useState } from 'react';
import { cancelRender, continueRender, delayRender } from 'remotion';

// The skin is read, not copied: the site's own stylesheets are loaded into this page, `data-skin`
// / `data-theme` are set on <html> exactly like the reader does, and the resulting custom
// properties are read back with getComputedStyle. A new skin, or the press shell redefining the
// tokens, therefore changes the video with no code change here (COORDINATION.md rule 2).
const SHEETS = ['mdshare.css', 'skins.css', 'cjk-fonts.css', 'skins2.css', 'skins-press.css', 'skins-press-shell.css'];
// Same Google Fonts request api/_lib/ui.js makes for the default warm skin (DM Sans, Instrument Serif).
const GOOGLE_FONTS = 'https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;1,9..40,400&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&display=swap';
const TOKENS = ['paper', 'paper-2', 'card', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'ok', 'ok-soft', 'bad', 'bad-soft', 'warn', 'radius', 'sans', 'serif', 'head', 'mono', 'cjk-head'];

const Ctx = createContext(null);
export const useSkin = () => useContext(Ctx);

const firstFamily = (stack) => (/^\s*('[^']+'|"[^"]+"|[^,]+)/.exec(stack || '') || [, ''])[1].trim();
const familyNames = (stack) => (stack || '').split(',').map((f) => f.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);

function loadSheet(href, required) {
  return new Promise((resolve, reject) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href;
    l.onload = () => resolve(true);
    l.onerror = () => (required ? reject(new Error(`could not load ${href}`)) : resolve(false));
    document.head.appendChild(l);
  });
}

export function SkinProvider({ skin, sample, children }) {
  const [tokens, setTokens] = useState(null);
  const [handle] = useState(() => delayRender('skin tokens + fonts', { timeoutInMilliseconds: 120000 }));
  useEffect(() => {
    (async () => {
      const site = skin.site.replace(/\/$/, '');
      await Promise.all([...SHEETS.map((s) => loadSheet(`${site}/assets/${s}`, s === 'mdshare.css')), loadSheet(GOOGLE_FONTS, false)]);
      const root = document.documentElement;
      if (skin.shell) root.setAttribute('data-shell', skin.shell); // the default look: press shell tokens (skins-press-shell.css)
      else if (skin.base && skin.base !== 'warm') root.setAttribute('data-skin', skin.base);
      root.setAttribute('data-theme', skin.theme || 'light');
      const cs = getComputedStyle(root);
      const t = {};
      for (const k of TOKENS) t[k] = cs.getPropertyValue(`--${k}`).trim();
      if (!t.paper || !t.ink || !t.accent) throw new Error(`skin "${skin.shell ? "press shell" : skin.base}" produced no colour tokens (is ${site} serving /assets/mdshare.css?)`);
      const cjk = t['cjk-head'] || "'LXGW WenKai', 'Noto Serif SC Display', 'Noto Sans SC'";
      t.fontBody = [firstFamily(t.sans), cjk, t.sans].filter(Boolean).join(', ');
      t.fontHead = [firstFamily(t.head || t.sans), cjk, t.head || t.sans].filter(Boolean).join(', ');
      t.fontMono = t.mono || 'monospace';
      t.radiusPx = parseFloat(t.radius) || 12;
      // Load exactly the font chunks the text needs (unicode-range), then wait until they are ready.
      const fams = new Set([...familyNames(t.fontBody).slice(0, 3), ...familyNames(t.fontHead).slice(0, 3), ...familyNames(t.mono).slice(0, 1)]);
      const text = String(sample).slice(0, 4000);
      await Promise.all([...fams].flatMap((f) => ['400', '500', '600', '700'].map((w) => document.fonts.load(`${w} 32px "${f}"`, text).catch(() => []))));
      await document.fonts.ready;
      document.body.style.margin = '0';
      document.body.style.background = t.paper;
      setTokens(t);
      continueRender(handle);
    })().catch((e) => cancelRender(e));
  }, []);
  if (!tokens) return null;
  return <Ctx.Provider value={tokens}>{children}</Ctx.Provider>;
}
