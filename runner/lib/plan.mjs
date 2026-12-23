import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const plans = JSON.parse(fs.readFileSync(path.join(ROOT, 'configs/experiments.json'), 'utf8')).experiments;

export function experimentPlan(name) {
  const plan = plans[name];
  if (!plan) throw new Error(`unknown experiment: ${name}`);
  return plan.cells.map((cell) => ({
    config: cell.config, case: cell.case, intent: cell.intent, expected: cell.expected.label,
    code: cell.expected.error_code, baseCase: cell.base_case, repeat: cell.repeat, rule: cell.rule,
  }));
}

export function experimentAssets(name) { return plans[name].assets; }
