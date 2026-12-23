import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { KNOWN_WASM } from '../known.mjs';

const KIND = { account: /account/, verifier: /verifier/, spending_limit: /spending_limit/, recipient_guard: /recipient_guard/, frequency_limit: /frequency/ };

test('known code matches the published builds', async () => {
  const manifest = JSON.parse(await fs.readFile(new URL('../../contracts/prebuilt/MANIFEST.json', import.meta.url), 'utf8'));
  assert.equal(KNOWN_WASM[manifest.call_guard.sha256], 'call_guard');
  for (const [file, hash] of Object.entries(manifest.files)) {
    if (file.includes('noop')) continue;
    assert.match(file, KIND[KNOWN_WASM[hash]] ?? /^$/, `${file} is not listed under its kind`);
  }
});

test('every public build in the rebuild list is recognised under its kind, and nothing else is', async () => {
  const list = await fs.readFile(new URL('../../scripts/known-builds.txt', import.meta.url), 'utf8');
  const builds = list.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(' '));
  for (const [kind, , , , , hash] of builds) assert.equal(KNOWN_WASM[hash], kind);
  const manifest = JSON.parse(await fs.readFile(new URL('../../contracts/prebuilt/MANIFEST.json', import.meta.url), 'utf8'));
  const firstGuard = '865381d517bf310dbd094ce8ac328bbde8ce8d9f80557033eaa257cd0eb7faa7';
  const sourced = new Set([...builds.map((build) => build[5]), ...Object.values(manifest.files), manifest.call_guard.sha256, firstGuard]);
  assert.deepEqual(Object.keys(KNOWN_WASM).filter((hash) => !sourced.has(hash)), []);
});
