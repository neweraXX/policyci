// Usage: node scripts/check-predictions.mjs <dir>   (called by check-predictions.sh)
// <dir>/<results file> is configs/experiments.json as it was at that file's prediction commit.
import fs from 'node:fs';
import path from 'node:path';
import { readExperiments } from '../verify/lib/experiments.mjs';

const dir = process.argv[2];
const published = process.argv[3] || 'evidence/published';
const exception = { name: 'token-matrix', commit: 'acfd014acb0fd755cb3580f42a608bd41b49dead' };

if (process.argv[2] === '--commit' || process.argv[2] === '--started-at') {
  const run = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')).run;
  console.log(process.argv[2] === '--commit' ? run.commit : run.started_at);
  process.exit(0);
}

function withoutCall(value) {
  if (Array.isArray(value)) return value.map(withoutCall);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'call')
    .map(([key, item]) => [key, withoutCall(item)]));
}

export function comparePredictionPlan(before, current) {
  return JSON.stringify(withoutCall(before)) === JSON.stringify(withoutCall(current));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  let failed = false;
  for (const [name, plan] of Object.entries(await readExperiments())) {
    const file = path.join(dir, path.basename(plan.file));
    const publishedFile = path.join(published, path.basename(plan.file));
    if (!fs.existsSync(publishedFile)) continue;
    const run = JSON.parse(fs.readFileSync(publishedFile, 'utf8')).run;
    if (!fs.existsSync(file)) {
      const allowed = name === exception.name && run.commit === exception.commit;
      const message = allowed ? 'in runner code at the recorded exception commit' : 'missing at its prediction commit';
      console.log(`${allowed ? 'note' : 'FAIL'} ${name}: plan was ${message}`);
      if (!allowed) failed = true;
      continue;
    }
    const before = JSON.parse(fs.readFileSync(file, 'utf8')).experiments[name];
    const same = comparePredictionPlan(before, plan);
    const callAdded = (before.cells || []).some((cell, index) => !cell.call && plan.cells[index]?.call);
    console.log(`${same ? 'ok  ' : 'FAIL'} ${name}: plan ${same ? 'kept all committed fields' : 'changed after its prediction commit'}`);
    if (same && callAdded) console.log(`note ${name}: call added later; committed fields remain unchanged`);
    if (!same) failed = true;
  }
  if (failed) process.exitCode = 1;
}
