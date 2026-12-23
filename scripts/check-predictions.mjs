// Usage: node scripts/check-predictions.mjs <dir>   (called by check-predictions.sh)
// <dir>/<results file> is configs/experiments.json as it was at that file's prediction commit.
import fs from 'node:fs';
import path from 'node:path';
import { canonical } from '../verify/lib/core.mjs';
import { readExperiments } from '../verify/lib/experiments.mjs';

const dir = process.argv[2];
for (const [name, plan] of Object.entries(await readExperiments())) {
  const file = path.join(dir, path.basename(plan.file));
  if (!fs.existsSync(file)) continue;
  const before = JSON.parse(fs.readFileSync(file, 'utf8')).experiments[name];
  const same = canonical(before) === canonical(plan);
  console.log(`${same ? 'ok  ' : 'FAIL'} ${name}: plan ${same ? 'was committed before the run' : 'changed after its prediction commit'}`);
  if (!same) process.exitCode = 1;
}
