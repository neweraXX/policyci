import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'verify/testdata/results.json');
const CLI = path.join(ROOT, 'verify/cli.mjs');

function serverFor(doc, oldestLedger, direct, horizonMismatch = false, malformedHorizon = false) {
  const byHash = new Map(doc.cells.map((cell) => [cell.execution.hash, cell]));
  return http.createServer(async (request, response) => {
    if (request.method === 'POST') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const rpc = JSON.parse(body);
      let result = { oldestLedger: oldestLedger, sequence: 999999 };
      if (rpc.method === 'getTransaction') {
        const cell = byHash.get(rpc.params.hash);
        result = direct ? { status: cell.execution.status, resultMetaXdr: 'AAAA', diagnosticEventsXdr: cell.execution.capture.rpc_events_b64 } : { status: 'NOT_FOUND' };
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      return;
    }
    const hash = request.url.split('/').at(-1);
    if (malformedHorizon) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{not-json');
      return;
    }
    const cell = byHash.get(hash);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ hash, successful: horizonMismatch && cell === doc.cells[0] ? cell.execution.status !== 'SUCCESS' : cell.execution.status === 'SUCCESS', ledger: cell.execution.ledger, envelope_xdr: cell.execution.envelope_xdr }));
  });
}

async function invoke(doc, oldestLedger, direct, horizonMismatch = false, malformedHorizon = false) {
  const server = serverFor(doc, oldestLedger, direct, horizonMismatch, malformedHorizon);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-online-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'verify-report.json');
  await fs.writeFile(input, `${JSON.stringify(doc)}\n`);
  const child = spawn(process.execPath, [CLI, 'verify-online', '--input', input, '--report', report, '--horizon', `http://127.0.0.1:${port}`, '--rpc', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  for await (const chunk of child.stdout) chunks.push(chunk);
  const errChunks = [];
  for await (const chunk of child.stderr) errChunks.push(chunk);
  const exit = await new Promise((resolve) => child.on('close', resolve));
  await new Promise((resolve) => server.close(resolve));
  return { exit, report: JSON.parse(await fs.readFile(report, 'utf8')), stderr: Buffer.concat(errChunks).toString() };
}

test('online direct provenance reads Horizon and RPC diagnostics', async () => {
  const doc = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const result = await invoke(doc, 1, true);
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.report.summary.direct, 41);
});

test('online retention expiry is stored_snapshot_only, not direct', async () => {
  const doc = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const result = await invoke(doc, 9999999, false);
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.report.summary.stored_snapshot_only, 41);
  assert.equal(result.report.summary.unreadable, 0);
});

test('online RPC network failure is exit 3, never expiration', async () => {
  const doc = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-rpc-down-'));
  const input = path.join(dir, 'results.json');
  const report = path.join(dir, 'verify-report.json');
  await fs.writeFile(input, `${JSON.stringify(doc)}\n`);
  const child = spawn(process.execPath, [CLI, 'verify-online', '--input', input, '--report', report, '--horizon', 'http://127.0.0.1:1', '--rpc', 'http://127.0.0.1:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = await new Promise((resolve) => child.on('close', resolve));
  const output = JSON.parse(await fs.readFile(report, 'utf8'));
  assert.equal(exit, 3);
  assert.match(output.errors.join(' '), /rpc_unreachable|http_error/i);
});

test('retention expiry still checks Horizon before using stored snapshot', async () => {
  const doc = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const result = await invoke(doc, 9999999, false, true);
  assert.equal(result.exit, 1);
  assert.match(result.report.errors.join(' '), /Horizon successful/i);
  assert.equal(result.report.summary.stored_snapshot_only, 41);
});

test('malformed Horizon JSON is a failed online verification', async () => {
  const doc = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
  const result = await invoke(doc, 1, true, false, true);
  assert.notEqual(result.exit, 0);
  assert.match(result.report.errors.join(' '), /invalid_json/i);
});

