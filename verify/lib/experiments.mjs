// The committed plan: which calls each experiment makes, under which policies, with which expected result.
import path from 'node:path';
import { canonical, ROOT, readJson } from './core.mjs';

const REQUEST_TYPES = Object.freeze({ SupplyCollateral: 2, WithdrawCollateral: 3, Borrow: 4 });

export async function readExperiments() {
  return (await readJson(path.join(ROOT, 'configs/experiments.json'))).experiments;
}

export async function experimentFor(input, name = null) {
  const plans = await readExperiments();
  const found = name ?? Object.keys(plans).find((key) => path.resolve(ROOT, plans[key].file) === path.resolve(input));
  if (name && !plans[name]) throw new Error(`unknown experiment: ${name}`);
  return found ? { name: found, ...plans[found] } : null;
}

export function plannedCell(plan, cell) {
  return plan.cells.find((item) => item.config === cell.config_id && item.case === cell.case_id) ?? null;
}

export function inventoryErrors(doc, plan) {
  const errors = [];
  const expected = new Set(plan.cells.map((cell) => `${cell.config}/${cell.case}`));
  const seen = new Set();
  for (const cell of doc.cells) {
    const key = `${cell.config_id}/${cell.case_id}`;
    if (seen.has(key)) errors.push(`cell ${key}: appears twice`);
    if (!expected.has(key)) errors.push(`cell ${key}: not in ${plan.name}`);
    seen.add(key);
  }
  for (const key of expected) if (!seen.has(key)) errors.push(`cell ${key}: missing from results`);
  return errors;
}

function requestsOf(value) {
  return (value ?? []).map((entries) => {
    const field = (name) => entries.find((entry) => entry.key === name)?.val;
    return { type: Number(field('request_type')), asset: field('address'), amount: String(field('amount')) };
  });
}

// Compares the call on the ledger with the planned one. `roles` maps account, bot, destination, attacker to addresses.
export function callErrors(call, planned, plan, roles) {
  const errors = [];
  const same = (what, actual, wanted) => {
    if (canonical(actual) !== canonical(wanted)) errors.push(`${what} differs from the planned call`);
  };
  same('contract', call.contract, plan.layer === 'token' ? plan.assets[planned.asset] : plan.assets.pool);
  same('function', call.fn, planned.fn);
  same('recipient', call.recipient, roles[planned.recipient]);
  if (planned.fn === 'transfer') {
    same('source', call.args[0], roles[planned.from]);
    same('amount', String(call.args[2]), planned.amount);
  }
  if (planned.fn === 'submit') {
    same('account arguments', call.args.slice(0, 2), [roles.account, roles.account]);
    same('request list', requestsOf(call.args[3]), planned.requests.map((request) => ({
      type: REQUEST_TYPES[request.type], asset: plan.assets[request.asset], amount: request.amount,
    })));
  }
  if (planned.fn === 'claim') same('account argument', call.args[0], roles.account);
  return errors;
}
