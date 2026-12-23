// Called by check-predictions.sh, which owns the git side.
//   node scripts/check-predictions.mjs runs     one line per published file: <file> <commit> <start, unix seconds>
//   node scripts/check-predictions.mjs compare  stdin: "<file> <plan at its commit, base64 or -->" per line
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readExperiments } from '../verify/lib/experiments.mjs';

// This run predates configs/experiments.json; its predictions are in runner code at that commit.
const BEFORE_PLANS = { name: 'token-matrix', commit: 'acfd014acb0fd755cb3580f42a608bd41b49dead' };

const runOf = (plan) => JSON.parse(fs.readFileSync(plan.file, 'utf8')).run;

/** Paths whose committed value changed or disappeared. Fields added later are allowed. */
export function changedFields(before, now, at = '') {
  if (before === null || typeof before !== 'object') return before === now ? [] : [at];
  if (now === null || typeof now !== 'object') return [at];
  if (Array.isArray(before) && before.length !== now.length) return [at];
  return Object.keys(before).flatMap((key) => changedFields(before[key], now[key], `${at}/${key}`));
}

/** Names of fields the plan gained after its commit. These were not predicted. */
export function addedFields(before, now) {
  if (now === null || typeof now !== 'object') return [];
  const names = Object.keys(now).flatMap((key) => {
    if (before !== null && typeof before === 'object' && key in before) return addedFields(before[key], now[key]);
    return Array.isArray(now) ? [] : [key];
  });
  return [...new Set(names)].sort();
}

function compare(name, plan, committed) {
  if (!committed) {
    const known = name === BEFORE_PLANS.name && runOf(plan).commit === BEFORE_PLANS.commit;
    return { ok: known, text: known ? 'predicted in runner code, before plans had a file' : 'no plan at its prediction commit' };
  }
  const changed = changedFields(committed.experiments[name] ?? null, plan);
  if (changed.length) return { ok: false, text: `changed after its prediction commit: ${changed.slice(0, 3).join(', ')}` };
  const added = addedFields(committed.experiments[name], plan);
  return { ok: true, text: `predictions were committed before the run${added.length ? `; added since: ${added.join(', ')}` : ''}` };
}

function committedPlans() {
  const lines = fs.readFileSync(0, 'utf8').trim().split('\n').map((line) => line.split(' '));
  return new Map(lines.map(([file, plan]) => [file, plan === '-' ? null : JSON.parse(Buffer.from(plan, 'base64'))]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const plans = Object.entries(await readExperiments());
  if (process.argv[2] === 'runs') {
    for (const [, plan] of plans) {
      const { commit, started_at: startedAt } = runOf(plan);
      console.log(plan.file, commit, Math.floor(Date.parse(startedAt) / 1000));
    }
  } else {
    const committed = committedPlans();
    for (const [name, plan] of plans) {
      const { ok, text } = compare(name, plan, committed.get(plan.file));
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${text}`);
      if (!ok) process.exitCode = 1;
    }
  }
}
