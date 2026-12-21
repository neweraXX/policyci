import fs from 'node:fs/promises';
import path from 'node:path';

const CONFIG_IDS = ['A', 'B', 'C', 'D'];
const DEPLOYMENT = Object.freeze({
  A: { account: 'v080/spike_account.wasm', verifier: 'v080/multisig_ed25519_verifier_example.wasm', noop: 'v080/spike_noop.wasm', spending: 'v080/multisig_spending_limit_policy_example.wasm', guard: null, mode: 1 },
  B: { account: 'main/matrix_account.wasm', verifier: 'main/multisig_ed25519_verifier_example.wasm', noop: 'main/spike_noop.wasm', spending: 'main/multisig_spending_limit_policy_example.wasm', guard: null, mode: 1 },
  C: { account: 'main/matrix_account.wasm', verifier: 'main/multisig_ed25519_verifier_example.wasm', noop: 'main/spike_noop.wasm', spending: 'main/multisig_spending_limit_policy_example.wasm', guard: 'main/multisig_recipient_guard_policy_example.wasm', mode: 3 },
  D: { account: 'main/matrix_account.wasm', verifier: 'main/multisig_ed25519_verifier_example.wasm', noop: 'main/spike_noop.wasm', spending: null, guard: null, mode: 0 },
});

// The config files are JSON-compatible YAML: this keeps the runner dependency-free
// while the repository lint still parses them as YAML against config.v1.json.
export async function loadConfig(root, id) {
  if (!CONFIG_IDS.includes(id)) throw new Error(`unsupported config ${id}`);
  const file = path.join(root, 'configs', `${id}.yaml`);
  const config = JSON.parse(await fs.readFile(file, 'utf8'));
  if (config.id !== id) throw new Error(`config file ${file} declares ${config.id}, expected ${id}`);
  return config;
}

export function configIds(value) {
  const ids = String(value || 'A').split(',').map((item) => item.trim()).filter(Boolean);
  if (!ids.length || ids.some((id) => !CONFIG_IDS.includes(id)) || new Set(ids).size !== ids.length) {
    throw new Error(`configs must be a unique subset of ${CONFIG_IDS.join(',')}`);
  }
  return ids;
}

export function deploymentPlan(id) {
  if (!CONFIG_IDS.includes(id)) throw new Error(`unsupported config ${id}`);
  return DEPLOYMENT[id];
}

export { CONFIG_IDS, DEPLOYMENT };
