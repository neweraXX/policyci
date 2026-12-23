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
