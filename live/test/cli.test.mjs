import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const ACCOUNT = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('wrong arguments exit 2 before anything is read', () => {
  for (const args of [[], ['check'], ['check', 'GABC'], ['check', ACCOUNT, '--key', 'bad'], ['check', ACCOUNT, '--nope']]) {
    const { status, stderr } = run(...args);
    assert.equal(status, 2, args.join(' '));
    assert.match(stderr, /usage|--key must be/);
  }
});

test('an unreachable network exits 3', () => {
  assert.equal(run('check', ACCOUNT, '--rpc', 'http://127.0.0.1:1').status, 3);
});
