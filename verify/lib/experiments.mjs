import path from 'node:path';
import { ROOT, readJson } from './core.mjs';

export async function readExperiments() {
  return (await readJson(path.join(ROOT, 'configs/experiments.json'))).experiments;
}

export async function experimentFor(input, name = null) {
  const plans = await readExperiments();
  if (name) {
    if (!plans[name]) throw new Error(`unknown experiment: ${name}`);
    return { name, ...plans[name] };
  }
  const absolute = path.resolve(input);
  const found = Object.entries(plans).find(([, plan]) => path.resolve(ROOT, plan.file) === absolute);
  return found ? { name: found[0], ...found[1] } : null;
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
