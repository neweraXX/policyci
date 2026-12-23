import { decodeCapture } from './core.mjs';
import { factsFrom } from './facts.mjs';

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
}

function baseCase(cell) { return cell.case_id.replace(/-c[0-9]+$/, ''); }

function cpu(cell) {
  try { return factsFrom({ envelope_xdr: cell.execution.envelope_xdr, events: decodeCapture(cell.execution.capture).events }).cpuInsn; }
  catch { return null; }
}

export function costSummary(cells) {
  const groups = new Map();
  for (const cell of cells) {
    if (!/-c[0-9]+$/.test(cell.case_id)) continue;
    const key = `${cell.config_id}\u0000${baseCase(cell)}`;
    const group = groups.get(key) || { config: cell.config_id, case: baseCase(cell), cells: [] };
    group.cells.push(cell); groups.set(key, group);
  }
  const rows = [];
  for (const group of groups.values()) {
    const ordered = [...group.cells].sort((a, b) => a.execution.ledger - b.execution.ledger).slice(1);
    for (const metric of ['cpu_insn', 'fee_charged']) {
      const values = ordered.map((cell) => metric === 'cpu_insn' ? cpu(cell) : cell.cost.fee_charged)
        .filter((value) => value !== null && value !== undefined).map((value) => metric === 'fee_charged' ? BigInt(value) : value);
      const value = median(values.map((item) => Number(item)));
      rows.push({ case: group.case, config: group.config, metric, n: values.length,
        value: metric === 'fee_charged' && value !== null ? String(value) : value });
    }
  }
  return rows;
}

// Extra CPU of a guarded permission over P0 for the same call, in percent of P0.
export function guardOverhead(cells) {
  const rows = costSummary(cells).filter((row) => row.metric === 'cpu_insn' && row.value !== null);
  return rows.filter((row) => row.config !== 'P0').map((row) => {
    const base = rows.find((other) => other.config === 'P0' && other.case === row.case);
    return { case: row.case, config: row.config, n: Math.min(row.n, base.n), percent: Math.round((row.value / base.value - 1) * 100) };
  });
}
