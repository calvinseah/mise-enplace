#!/usr/bin/env node
// Boot check — start the server, confirm it comes up without crashing, then exit.
// Run from the app/ directory. deploy.sh runs this against the COMMITTED code
// (in a throwaway git worktree) so a crash — e.g. committed code that needs a file
// you forgot to `git add` — is caught here instead of on Railway.
const { spawn } = require('child_process');
const os = require('os'), path = require('path'), fs = require('fs');
const tmpDb = path.join(os.tmpdir(), 'mise-bootcheck-' + Date.now() + '.db');
const child = spawn(process.execPath, ['server.js'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: '0', DB_PATH: tmpDb, NODE_ENV: 'production' }
});
let out = '', settled = false;
const READY = /Restaurant Management|Clock-in:\s*http|listening|server (running|started)/i;
function done(code, msg) {
  if (settled) return; settled = true;
  try { child.kill('SIGKILL'); } catch (e) {}
  try { fs.unlinkSync(tmpDb); } catch (e) {}
  if (msg) process.stderr.write(msg + '\n');
  process.exit(code);
}
child.stdout.on('data', d => { out += d; if (READY.test(out)) done(0, '✅ Boot check passed — the server starts cleanly.'); });
child.stderr.on('data', d => { out += d; });
child.on('error', e => done(1, '❌ Boot check could not run: ' + e.message));
child.on('exit', () => { if (!settled) done(1, '❌ Boot check FAILED — the server crashed on startup:\n' + out.slice(-1800)); });
setTimeout(() => done(1, '❌ Boot check timed out — the server never reported ready:\n' + out.slice(-1800)), 20000);
