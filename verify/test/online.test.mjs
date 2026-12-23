// Online verification against a local server that answers in the shape of Horizon and Soroban RPC.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Address, xdr } from '@stellar/stellar-sdk';
import { ROOT, readJson } from '../lib/core.mjs';
import { verifyOnline } from '../lib/online.mjs';

const load = (name) => readJson(path.join(ROOT, `evidence/published/${name}-results.json`));
const plans = (await readJson(path.join(ROOT, 'configs/experiments.json'))).experiments;
const pick = (doc, id) => doc.cells.find((cell) => `${cell.config_id}/${cell.case_id}` === id);

function instanceEntry(contract, wasmHash) {
  const instance = new xdr.ScContractInstance({
    executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHash, 'hex')), storage: null,
  });
  return xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
    ext: new xdr.ExtensionPoint(0), contract: new Address(contract).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent(),
    val: xdr.ScVal.scvContractInstance(instance),
  })).toXDR('base64');
}

function requestedContract(keys) {
  return Address.fromScAddress(xdr.LedgerKey.fromXDR(keys[0], 'base64').contractData().contract()).toString();
}

// The honest network, built from an untouched copy of the published file.
function honestNetwork(doc) {
  const cells = new Map(doc.cells.map((cell) => [cell.execution.hash, cell]));
  const wasm = Object.fromEntries(plans['blend-matrix'].configurations.P1.policies.map((policy) => [policy.role, policy.wasm]));
  const code = Object.fromEntries(Object.keys(wasm).map((role) => [doc.setup.policies[role], wasm[role]]));
  return {
    transaction: (hash) => {
      const { execution, cost } = cells.get(hash);
      return {
        successful: execution.status === 'SUCCESS', ledger: execution.ledger, envelope_xdr: execution.envelope_xdr,
        fee_charged: cost.fee_charged ?? '100', created_at: '2026-12-23T02:15:00Z',
      };
    },
    getHealth: () => ({ status: 'healthy', latestLedger: 9, oldestLedger: 1, ledgerRetentionWindow: 120960 }),
    getTransaction: ({ hash }) => {
      const { execution } = cells.get(hash);
      return { status: execution.status, ledger: execution.ledger, diagnosticEventsXdr: execution.capture.rpc_events_b64 };
    },
    getLedgerEntries: ({ keys }) => {
      const contract = requestedContract(keys);
      return { entries: [{ key: keys[0], xdr: instanceEntry(contract, code[contract]) }] };
    },
  };
}

async function verify({ name = 'blend-matrix', network = {}, edit = () => {}, commitTimestamp }) {
  const doc = await load(name);
  const answers = { ...honestNetwork(structuredClone(doc)), ...network };
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const call = body && JSON.parse(body);
    const answer = call ? answers[call.method](call.params) : answers.transaction(request.url.split('/').at(-1));
    response.end(typeof answer === 'string' ? answer : JSON.stringify(call ? { jsonrpc: '2.0', id: 1, result: answer } : answer));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'policyci-online-'));
  edit(doc);
  for (const cell of doc.cells) delete cell.integrity;
  await fs.writeFile(path.join(dir, 'results.json'), JSON.stringify(doc));
  const report = await verifyOnline({
    input: path.join(dir, 'results.json'), report: path.join(dir, 'report.json'),
    horizonUrl: url, rpcUrl: url, experiment: name, commitTimestamp,
  });
  server.close();
  return report;
}

const expired = () => ({ status: 'NOT_FOUND' });
const oldest = (ledger) => () => ({ status: 'healthy', oldestLedger: ledger });

for (const name of ['blend-matrix', 'two-accounts']) {
  test(`${name} passes with events read from the network`, async () => {
    const report = await verify({ name });
    assert.deepEqual(report.errors, []);
    assert.equal(report.summary.direct, report.summary.total);
  });
}

for (const name of ['blend-matrix', 'blend-extra', 'two-accounts']) {
  test(`${name} still passes after the RPC has dropped every transaction`, async () => {
    const report = await verify({ name, network: { getTransaction: expired, getHealth: oldest(99_999_999) } });
    assert.deepEqual(report.errors, []);
    assert.equal(report.summary.stored_snapshot_only, report.summary.total);
  });
}

test('expired and current transactions can be mixed', async () => {
  const doc = await load('blend-extra');
  const honest = honestNetwork(doc);
  const cut = 6393700;
  const ledgerOf = (hash) => doc.cells.find((cell) => cell.execution.hash === hash).execution.ledger;
  const getTransaction = (params) => (ledgerOf(params.hash) < cut ? expired() : honest.getTransaction(params));
  const report = await verify({ name: 'blend-extra', network: { getTransaction, getHealth: oldest(cut) } });
  assert.deepEqual(report.errors, []);
  assert.ok(report.summary.direct > 0 && report.summary.stored_snapshot_only > 0);
});

function rejected(name, options, reason, exit = 1) {
  test(`rejected: ${name}`, async () => {
    const report = await verify(options);
    assert.equal(report.exit_code, exit, report.errors.join('\n'));
    assert.match(report.errors.join('\n'), reason);
  });
}

rejected('a transaction the RPC should still have but does not', { network: { getTransaction: expired } }, /still keeps its ledger/);

rejected('an expired block that uses itself as control', {
  network: { getTransaction: expired, getHealth: oldest(99_999_999) },
  edit: (doc) => { const cell = pick(doc, 'P1/K3'); cell.control.hash = cell.execution.hash; },
}, /K3\/P1: blocked control did not succeed/);

rejected('a CPU number edited in the saved events', {
  edit: (doc) => {
    const events = pick(doc, 'P1/K1').execution.capture.rpc_events_b64;
    const index = events.findIndex((event) => Buffer.from(event, 'base64').includes('cpu_insn'));
    const bytes = Buffer.from(events[index], 'base64');
    bytes.writeBigUInt64BE(41_992_280n, bytes.length - 8);
    events[index] = bytes.toString('base64');
  },
}, /K1\/P1: saved event \d+ differs from the network/);

rejected('an envelope with its outer signature removed', {
  edit: (doc) => {
    const { execution } = pick(doc, 'P0/K3');
    const envelope = xdr.TransactionEnvelope.fromXDR(execution.envelope_xdr, 'base64');
    envelope.v1().signatures([]);
    execution.envelope_xdr = envelope.toXDR('base64');
  },
}, /K3\/P0: Horizon envelope differs/);

rejected('policies that run other code than the plan names', {
  network: { getLedgerEntries: ({ keys }) => ({ entries: [{ xdr: instanceEntry(requestedContract(keys), '0'.repeat(64)) }] }) },
}, /policy code differs from configuration P1/);

test('policy code that can no longer be read leaves the result incomplete, not wrong', async () => {
  const report = await verify({ network: { getLedgerEntries: () => ({ entries: [] }) } });
  assert.deepEqual(report.errors, []);
  assert.equal(report.exit_code, 2);
  assert.match(report.incomplete.join('\n'), /can no longer be read/);
});

rejected('a prediction commit dated after the transactions', { commitTimestamp: '2026-12-23T10:00:00+07:00' }, /dated after/);

rejected('a health answer without oldestLedger', { network: { getHealth: () => ({ status: 'healthy' }) } }, /oldestLedger/, 3);

rejected('a Horizon answer that is not JSON', { network: { transaction: () => '<html>' } }, /not JSON/, 3);
