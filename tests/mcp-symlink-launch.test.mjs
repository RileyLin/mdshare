// tests/mcp-symlink-launch.test.mjs
//
// H1 (adversarial review, 2026-12-02): both the MCP server (mcp/src/index.ts) and the CLI
// (mcp/bin/mdshare-cli.mjs) decided "am I the process entrypoint?" by comparing import.meta.url
// to a raw `file://${process.argv[1]}` string. Through a bin SYMLINK -- exactly how every
// documented install path launches both (`npx -y mdshare`, `npx -y -p mdshare mdshare-cli ...`
// resolve through node_modules/.bin/*, npm-managed symlinks) -- argv[1] is the symlink path while
// import.meta.url is the RESOLVED REAL path, so the comparison was always false and main() never
// ran: both exited 0 silently, with no reply and no error (1.0.3 was broken this way in the
// field; this repo's own tests never caught it because every test imports/runs by real path).
// This builds the real dist/, launches it through a real symlink (the same shape npm creates
// under node_modules/.bin/), and proves both now answer. Mirrors
// contract/c2c/adversarial-c2c-tools/bin-symlink.sh's repro exactly.
//
// Skips (does not fail) when mcp/'s own node_modules isn't installed locally -- the root CI
// "verify" job never runs `npm ci` inside mcp/ (same reason tests/agents-page.test.mjs's
// dist-presence check skips there); the dedicated "mcp" CI job (L8, .github/workflows/ci.yml)
// builds mcp/, packs it, installs the tarball into a scratch dir and launches it through its own
// real bin symlink on every push, so H1 stays covered end to end even when this file skips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mcpDir = join(root, 'mcp');
const tscBin = join(mcpDir, 'node_modules', '.bin', 'tsc');
const sdkDir = join(mcpDir, 'node_modules', '@modelcontextprotocol');
const mcpDepsReady = existsSync(tscBin) && existsSync(sdkDir);
const skipReason = mcpDepsReady ? false : 'mcp/node_modules not installed locally (cd mcp && npm install) -- the dedicated "mcp" CI job covers H1 on every push regardless';

function rpc(child, method, params, id, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let buf = '';
    const timer = setTimeout(() => { child.stdout.off('data', onData); resolve({ timeout: true }); }, timeoutMs);
    function onData(d) {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === id) { clearTimeout(timer); child.stdout.off('data', onData); resolve(msg); return; }
      }
    }
    child.stdout.on('data', onData);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test(
  'MCP server (built dist/index.js), launched through a bin symlink exactly like npx/npm install it, answers initialize and tools/list (H1)',
  { skip: skipReason },
  async () => {
    execFileSync(tscBin, { cwd: mcpDir, stdio: 'ignore' });
    const distIndex = join(mcpDir, 'dist', 'index.js');
    assert.ok(existsSync(distIndex), 'tsc did not produce mcp/dist/index.js');

    const scratch = mkdtempSync(join(tmpdir(), 'mdshare-symlink-'));
    let child;
    try {
      // The exact shape npm creates on install: <pkg>/node_modules/mdshare/dist/index.js (the
      // real file), <pkg>/node_modules/.bin/mdshare (a SYMLINK to it), and the sdk dependency
      // hoisted to the top-level node_modules -- argv[1] is the symlink, import.meta.url is the
      // real path, the exact relationship a real `npm install mdshare` leaves on disk.
      const pkgDir = join(scratch, 'node_modules', 'mdshare');
      mkdirSync(pkgDir, { recursive: true });
      cpSync(join(mcpDir, 'dist'), join(pkgDir, 'dist'), { recursive: true });
      mkdirSync(join(scratch, 'node_modules', '.bin'), { recursive: true });
      symlinkSync(join(pkgDir, 'dist', 'index.js'), join(scratch, 'node_modules', '.bin', 'mdshare'));
      symlinkSync(sdkDir, join(scratch, 'node_modules', '@modelcontextprotocol'));

      child = spawn(process.execPath, [join(scratch, 'node_modules', '.bin', 'mdshare')], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d; });

      const init = await rpc(child, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } }, 1);
      assert.ok(!init.timeout, `server launched through a symlink never answered initialize (the H1 bug: main() never runs through a symlinked argv[1]) -- stderr: ${stderr}`);
      assert.equal(init.result?.serverInfo?.name, 'mdshare');

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const list = await rpc(child, 'tools/list', {}, 2);
      assert.ok(!list.timeout, 'server launched through a symlink never answered tools/list');
      assert.ok(Array.isArray(list.result?.tools) && list.result.tools.length >= 14, `expected all 14 tools through the symlink, got: ${JSON.stringify(list.result?.tools?.map((t) => t.name))}`);
    } finally {
      child?.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test('mdshare-cli, launched through a bin symlink exactly like npx install it, actually runs main() (H1)', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'mdshare-cli-symlink-'));
  try {
    const realDir = join(scratch, 'real');
    mkdirSync(realDir, { recursive: true });
    cpSync(join(mcpDir, 'bin', 'mdshare-cli.mjs'), join(realDir, 'mdshare-cli.mjs'));
    const binDir = join(scratch, 'bin');
    mkdirSync(binDir, { recursive: true });
    symlinkSync(join(realDir, 'mdshare-cli.mjs'), join(binDir, 'mdshare-cli'));

    // Before H1's fix, main() never ran through the symlink: the process just exited 0 with
    // nothing printed anywhere (not an error -- the OLD bug was silence, not a crash). `--help`
    // is an unrecognized command, so a correctly-running main() prints the usage block to stderr
    // and exits 1 -- the distinguishing, observable proof that main() actually executed.
    assert.throws(
      () => execFileSync(process.execPath, [join(binDir, 'mdshare-cli'), '--help'], { encoding: 'utf8' }),
      (e) => {
        const text = String(e.stderr || '') + String(e.stdout || '');
        assert.match(text, /mdshare-cli/, `expected the usage banner through the symlink, got: ${JSON.stringify(text.slice(0, 200))}`);
        assert.match(text, /Commands:/);
        return true;
      },
      'mdshare-cli --help through a symlink should exit non-zero with the usage banner (proof main() ran, not a silent exit 0)',
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
