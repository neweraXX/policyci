import path from 'node:path';
import { ROOT, readJson } from './core.mjs';

const WASM = Object.freeze({
  v080Limit: '96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5',
  mainLimit: 'e4c6204327458bb9242098f46e4653b6dff380b112527f43131a5b4a879fccd2',
  recipient: 'efec9c5cf9043dfa0c3a9278269107ddabec6c2d32ca3d3c1a8a688591cdbfd0',
  frequency: 'dec1113ac3b651f1239cfb8ac356ea066fb8325ef20a9aa8a1c3827885bfe852',
  guard: 'd1b1cf479f7c6e78157f25ab51d996e2cdfad45173204bf669f31d577ec61038',
});

const CONFIGS = Object.freeze({
  A: { policies: [{ role: 'spending_limit', wasm: WASM.v080Limit }] },
  B: { policies: [{ role: 'spending_limit', wasm: WASM.mainLimit }] },
  C: { policies: [{ role: 'spending_limit', wasm: WASM.mainLimit }, { role: 'recipient_guard', wasm: WASM.recipient }] },
  D: { policies: [] },
  P0: { policies: [{ role: 'frequency_limit', wasm: WASM.frequency }] },
  P1: { policies: [{ role: 'frequency_limit', wasm: WASM.frequency }, { role: 'call_guard', wasm: WASM.guard }] },
  P2: { policies: [{ role: 'frequency_limit', wasm: WASM.frequency }, { role: 'call_guard', wasm: WASM.guard }] },
});

const TOKEN_ASSETS = Object.freeze({
  xlm_sac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
});
const BLEND_ASSETS = Object.freeze({
  pool: 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
  xlm_sac: 'xlm_sac', usdc: 'usdc', blnd: 'blnd',
});

function tokenCall(cell) {
  const amount = { K1: '100000000', K2: '200000000', K3: '1500000000', K4: '100000000' }[cell.case];
  return { fn: 'transfer', from: 'account', recipient: cell.case === 'K2' ? 'attacker' : 'destination', asset: 'xlm_sac', amount };
}

function blendCall(cell) {
  const claim = cell.case.startsWith('K1') || cell.case.startsWith('K2');
  const recipient = cell.case.startsWith('K2') || cell.case === 'K3' || cell.case === 'K6b' || cell.case === 'K7'
    ? 'bot' : 'account';
  if (claim) return { fn: 'claim', recipient, requests: [] };
  const requests = cell.case === 'K5'
    ? [{ type: 'Borrow', asset: 'usdc', amount: '100000' }]
    : [{ type: 'WithdrawCollateral', asset: 'xlm_sac', amount: '10000000' }];
  if (cell.case === 'K6a') requests.push({ type: 'Borrow', asset: 'usdc', amount: '10000' });
  if (cell.case === 'K6b') requests.push({ type: 'WithdrawCollateral', asset: 'xlm_sac', amount: '10000000' });
  return { fn: 'submit', recipient, requests };
}

function defaultCall(planName, cell) {
  return planName === 'token-matrix' ? tokenCall(cell) : blendCall(cell);
}

export async function readExperiments() {
  return (await readJson(path.join(ROOT, 'configs/experiments.json'))).experiments;
}

export async function experimentFor(input, name = null) {
  const plans = await readExperiments();
  if (name) {
    if (!plans[name]) throw new Error(`unknown experiment: ${name}`);
    return {
      name, ...plans[name], configurations: plans[name].configurations || CONFIGS,
      assets: plans[name].assets || (plans[name].layer === 'token' ? TOKEN_ASSETS : BLEND_ASSETS),
    };
  }
  const absolute = path.resolve(input);
  const found = Object.entries(plans).find(([, plan]) => path.resolve(ROOT, plan.file) === absolute);
  return found ? {
    name: found[0], ...found[1], configurations: found[1].configurations || CONFIGS,
    assets: found[1].assets || (found[1].layer === 'token' ? TOKEN_ASSETS : BLEND_ASSETS),
  } : null;
}

export function configPlan(plan, configId) {
  return plan?.configurations?.[configId] || CONFIGS[configId] || null;
}

export function callPlan(plan, cell) {
  const expected = plan?.cells.find((item) => item.config === cell.config_id && item.case === cell.case_id);
  return expected?.call || defaultCall(plan?.name, { ...cell, ...expected, case: expected?.case || cell.case_id });
}

export function planErrors(doc, plan) {
  if (!plan) return ['no experiment plan for input; pass --experiment'];
  const expected = new Map(plan.cells.map((cell) => [`${cell.config}/${cell.case}`, cell]));
  const actual = new Map();
  const errors = [];
  for (const cell of doc.cells || []) {
    const key = `${cell.config_id}/${cell.case_id}`;
    if (actual.has(key)) errors.push(`cell ${key}: duplicate plan pair`);
    actual.set(key, cell);
    if (!expected.has(key)) errors.push(`cell ${key}: not in ${plan.name || 'experiment'}`);
  }
  for (const key of expected.keys()) if (!actual.has(key)) errors.push(`cell ${key}: missing from results`);
  if (doc.cells?.length !== expected.size) errors.push(`results has ${doc.cells?.length || 0} cells; expected ${expected.size}`);
  return errors;
}

export function expectedCell(plan, cell) {
  return plan?.cells.find((item) => item.config === cell.config_id && item.case === cell.case_id) || null;
}

export { BLEND_ASSETS, CONFIGS, TOKEN_ASSETS, WASM };
