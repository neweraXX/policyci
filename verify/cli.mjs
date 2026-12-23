#!/usr/bin/env node
import path from 'node:path';
import { ROOT } from './lib/core.mjs';
import { EXIT, verifyOffline } from './lib/verifier.mjs';
import { verifyOnline } from './lib/online.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function inputPath() { return arg('--input', null); }

function printReport(report) {
  console.log('id                         provenance           result  reason');
  console.log('--------------------------------------------------------------------------');
  for (const cell of report.cells || []) {
    console.log(`${cell.id.padEnd(26)} ${cell.provenance.padEnd(20)} `
      + `${cell.ok ? 'PASS' : 'FAIL '}  ${(cell.reasons || []).join('; ') || 'ok'}`);
  }
  if (report.summary) {
    console.log(`summary: total=${report.summary.total} direct=${report.summary.direct} `
      + `stored_snapshot_only=${report.summary.stored_snapshot_only} `
      + `unreadable=${report.summary.unreadable}`);
  }
  if (report.mode === 'online' && report.summary) {
    console.log(`events from network: ${report.summary.direct}, from saved capture: ${report.summary.stored_snapshot_only}`);
  }
  if (report.checksum_not_independent) {
    console.log('note: stored-file checksum is an internal tamper signal, '
      + 'not independent network confirmation.');
  }
  for (const text of report.incomplete ?? []) console.error(`incomplete: ${text}`);
  if (report.errors?.length) console.error(report.errors.map((e) => `error: ${e}`).join('\n'));
}

const mode = process.argv[2] || 'verify';
const reportFile = arg('--report', path.join(ROOT, 'verify-report.json'));
const input = inputPath();
if (!input) {
  console.error('usage: node verify/cli.mjs <verify|verify-online> --input <results.json> [--experiment <name>] [--report <file>]');
  process.exit(2);
}
let result;
if (mode === 'verify') result = await verifyOffline({ input, report: reportFile, experiment: arg('--experiment', null) });
else if (mode === 'verify-online') {
  result = await verifyOnline({
    input, report: reportFile, experiment: arg('--experiment', null),
    horizonUrl: arg('--horizon', process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org'),
    rpcUrl: arg('--rpc', process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org'),
    commitTimestamp: arg('--commit-time', null),
  });
}
else { console.error(`unknown command: ${mode}`); process.exitCode = EXIT.UNREADABLE; }
if (result) { printReport(result); process.exitCode = result.exit_code; }

