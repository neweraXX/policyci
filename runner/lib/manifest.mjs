import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function verifyManifest(root) {
  const manifestPath = path.join(root, 'contracts/prebuilt/MANIFEST.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  for (const [relative, expected] of Object.entries(manifest.files)) {
    const file = path.join(root, 'contracts/prebuilt', relative);
    const actual = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
    if (actual !== expected) throw new Error(`WASM sha256 mismatch for ${relative}: expected ${expected}, got ${actual}`);
  }
  if (manifest.call_guard?.path && manifest.call_guard?.sha256) {
    const file = path.resolve(root, 'contracts/prebuilt', manifest.call_guard.path);
    const actual = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
    if (actual !== manifest.call_guard.sha256) throw new Error(`WASM sha256 mismatch for call_guard: expected ${manifest.call_guard.sha256}, got ${actual}`);
  }
  return manifest;
}
