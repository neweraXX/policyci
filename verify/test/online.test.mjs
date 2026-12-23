import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.join(ROOT, 'evidence/published/blend-matrix-results.json');
const EXTRA = path.join(ROOT, 'evidence/published/blend-extra-results.json');
const CLI = path.join(ROOT, 'verify/cli.mjs');

function serverFor(doc, oldestLedger, mode = 'direct') {
  const byHash = new Map(doc.cells.map((cell) => [cell.execution.hash, cell]));
  return http.createServer(async (request, response) => {
    if (request.method === 'POST') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const rpc = JSON.parse(body);
      if (rpc.method === 'getHealth') {
        if (mode === 'health-fail') { response.writeHead(500); response.end(); return; }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {
          status: 'healthy', latestLedger: 9, latestLedgerCloseTime: 'now', oldestLedger,
          oldestLedgerCloseTime: 'then', ledgerRetentionWindow: 1000,
        } }));
        return;
      }
      if (rpc.method === 'getLatestLedger') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {
          id: 'x', protocolVersion: 23, sequence: 9, closeTime: 'now',
          headerXdr: 'AAAA', metadataXdr: 'AAAA',
        } }));
        return;
      }
      const cell = byHash.get(rpc.params.hash);
      const expired = mode === 'not-found' || mode === 'expired'
        || (mode === 'expired-partial' && rpc.params.hash === doc.cells[0].execution.hash);
      const result = expired
        ? { status: 'NOT_FOUND' }
        : { status: cell.execution.status, ledger: cell.execution.ledger,
          diagnosticEventsXdr: mode === 'events-different'
            ? doc.cells[1].execution.capture.rpc_events_b64 : cell.execution.capture.rpc_events_b64 };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      return;
    }
    const cell = byHash.get(request.url.split('/').at(-1));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      successful: cell.execution.status === 'SUCCESS', ledger: cell.execution.ledger,
      created_at: '2026-12-22T00:00:00Z',
      envelope_xdr: mode === 'envelope-different' ? `${cell.execution.envelope_xdr.slice(0, -1)}A` : cell.execution.envelope_xdr,
      fee_charged: cell.cost.fee_charged,
    }));
  });
}

async function invoke(doc, oldestLedger, mode, experiment = 'blend-matrix', commitTime = null) {
  const server = serverFor(doc, oldestLedger, mode);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-online-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'report.json');
  await fs.writeFile(input, JSON.stringify(doc));
  const args = [CLI, 'verify-online', '--input', input,
    '--experiment', experiment, '--report', report,
    '--horizon', `http://127.0.0.1:${port}`, '--rpc', `http://127.0.0.1:${port}`];
  if (commitTime) args.push('--commit-time', commitTime);
  const child = spawn(process.execPath, args);
  const exit = await new Promise((resolve) => child.on('close', resolve));
  await new Promise((resolve) => server.close(resolve));
  return { exit, report: JSON.parse(await fs.readFile(report, 'utf8')) };
}

test('online direct provenance reads all network events before controls', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 1, 'direct');
  assert.equal(result.exit, 0, result.report.errors?.join(' '));
  assert.equal(result.report.summary.direct, 15);
  assert.equal(result.report.summary.events_from_network, 15);
});

test('NOT_FOUND below getHealth.oldestLedger uses stored_snapshot_only', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 99999999, 'expired');
  assert.equal(result.exit, 0, result.report.errors?.join(' '));
  assert.equal(result.report.summary.stored_snapshot_only, 15);
  assert.equal(result.report.summary.events_from_saved_capture, 15);
});

test('all expired Blend-extra cells still share facts and controls', async () => {
  const doc = JSON.parse(await fs.readFile(EXTRA, 'utf8'));
  const result = await invoke(doc, 99999999, 'expired', 'blend-extra');
  assert.equal(result.exit, 0, result.report.errors?.join(' '));
  assert.equal(result.report.summary.stored_snapshot_only, 28);
});

test('partially expired cells still verify with the shared context', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 99999999, 'expired-partial');
  assert.equal(result.exit, 0, result.report.errors?.join(' '));
  assert.equal(result.report.summary.stored_snapshot_only, 1);
  assert.equal(result.report.summary.direct, 14);
});

test('NOT_FOUND inside retention is a mismatch, not expiration', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 1, 'not-found');
  assert.notEqual(result.exit, 0);
  assert.match(result.report.errors.join(' '), /NOT_FOUND before retention/i);
});

test('getHealth failure is infrastructure exit 3', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 1, 'health-fail');
  assert.equal(result.exit, 3);
});

test('online rejects a saved envelope that differs from Horizon', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 1, 'envelope-different');
  assert.match(result.report.errors.join(' '), /Horizon envelope differs from saved envelope/);
});

test('online rejects a saved event list that differs from RPC', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 1, 'events-different');
  assert.match(result.report.errors.join(' '), /network diagnostic event differs at index/);
});

test('online rejects a prediction commit after the first Horizon ledger', async () => {
  const doc = JSON.parse(await fs.readFile(FILE, 'utf8'));
  const result = await invoke(doc, 1, 'direct', 'blend-matrix', '2026-12-23T00:00:00Z');
  assert.match(result.report.errors.join(' '), /after the first Horizon ledger timestamp/);
});
