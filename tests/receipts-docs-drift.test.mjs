// Docs drift (receipts fix, 2026-12-07): Riley answered 3 decision cards/verdicts, Kit acked and
// replied within minutes, and his mdshare page showed nothing -- the UI gap is fixed elsewhere in
// this change (public/assets/loop.js renders a receipt under a card/verdict bar/panel item, not
// only under a highlighted quote), but an agent that never calls ack/resolve on a non-"revise"
// item (a verdict, an approved/good label, a record-only card answer) would still look silent on
// the page, because there would be nothing for the new UI to render. Pins that public/agents.md
// and public/llms.txt both say, explicitly, to ack and reply even those -- not just a "revise"
// item -- so a future doc edit that drops this instruction fails loudly instead of quietly
// reintroducing the exact silence Riley reported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const agentsMd = readFileSync(join(ROOT, 'public', 'agents.md'), 'utf8');
const llms = readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8');
const guide = readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8');

test('agents.md tells an agent to resolve with a reply even when no new version is needed', () => {
  assert.match(agentsMd, /EVEN for an item that doesn't need a new version/, 'agents.md should explicitly cover verdicts/approved labels/record-only answers, not just a "revise" item');
  assert.match(agentsMd, /`resolved_in`/, 'agents.md should name resolved_in as optional for a record/decision reply');
});

test('llms.txt documents resolved_in as optional on ?action=resolve, and names the record/decision case', () => {
  assert.match(llms, /"resolved_in"\?:/, 'llms.txt should mark resolved_in optional in the resolve shape');
  assert.match(llms, /record\/decision-only card answer/, 'llms.txt should name the no-new-version reply case explicitly');
});

test('llms.txt no longer claims the ack chip text is "Kit 正在改…" (receipts fix changed it to "<agent> 收到了 · <time>")', () => {
  assert.doesNotMatch(llms, /Kit 正在改/, 'llms.txt should not describe the retired ack chip copy');
  assert.match(llms, /收到了/, 'llms.txt should describe the new ack line copy');
});

test('guide.md (human-facing) documents the receipt states and the replies-count badge', () => {
  assert.match(guide, /已发送/, 'guide.md should name the "sent" receipt state');
  assert.match(guide, /收到了/, 'guide.md should name the "acked" receipt state');
  assert.match(guide, /回复 N/, 'guide.md should name the dock pill\'s replies-count badge');
  assert.match(guide, /5 分钟|已等 N 分钟/, 'guide.md should mention the stuck-after-5-minutes signal');
});
