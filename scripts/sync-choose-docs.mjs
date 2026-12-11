#!/usr/bin/env node
// Rewrites the "## Which block?" section of public/agents.md, llms.txt, guide.md and the body of public/choose.md from
// api/_lib/choose.js (the single source). tests/choose-guide.test.mjs fails when a doc is stale; run this to fix it:
//   node scripts/sync-choose-docs.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { chooseSection, CHOOSE_INTRO, chooseTable } from '../api/_lib/choose.js';

const PUBLIC = new URL('../public/', import.meta.url);
const read = (n) => readFileSync(new URL(n, PUBLIC), 'utf8');
const section = chooseSection();
// docs where the section is anchored before a known heading when it is not there yet
const ANCHOR = { 'agents.md': '## Customizing how a document looks', 'llms.txt': '## How to write a document that reads well', 'guide.md': '## Callouts' };

for (const name of Object.keys(ANCHOR)) {
  let t = read(name);
  const at = t.indexOf('\n## Which block?\n');
  if (at >= 0) {
    const from = at + 1;
    const next = t.indexOf('\n## ', from + 5);
    t = `${t.slice(0, from)}${section}${next >= 0 ? t.slice(next) : ''}`; // t.slice(next) starts with "\n## ": one blank line after the table
  } else {
    const i = t.indexOf(ANCHOR[name]);
    if (i < 0) throw new Error(`anchor missing in ${name}`);
    t = `${t.slice(0, i)}${section}\n${t.slice(i)}`;
  }
  writeFileSync(new URL(name, PUBLIC), t);
}

let c = read('choose.md');
const head = '# Which block?\n\n';
const tail = '\n## What `mdshare-cli doctor` flags';
const a = c.indexOf(head); const b = c.indexOf(tail);
if (a !== 0 || b < 0) throw new Error('choose.md layout changed');
const intro = CHOOSE_INTRO.replace(' The same table lives at [/choose.md](/choose.md).', '');
c = `${head}${intro}\n\n${chooseTable()}\n${c.slice(b)}`;
writeFileSync(new URL('choose.md', PUBLIC), c);
console.log('synced agents.md, llms.txt, guide.md, choose.md');
