// Five calls, two accounts. Choosing a call shows what was recorded; "Simulate on testnet" signs it with the public demo key and simulates it.
import { simulateCall } from '../live/attack.mjs';
import { demo, el, reason, runner, txLink } from './dom.js';
import { outcome } from './outcomes.js';
import { show } from './scene.js';

const sdk = window.StellarSdk;
const form = document.getElementById('try');
const names = Object.keys(demo.accounts);
let shown = 0; // a newer choice makes answers to an older one void

function showRecorded(name, id, ...note) {
  const recorded = demo.recorded[name][id];
  show(name, outcome(id, recorded), el('b', {}, 'Recorded'), ' ', el('span', {}, 'testnet transaction ', txLink(recorded.hash)), ...note);
}

function refusedBy(contract, account) {
  if (contract === account) return 'account';
  if (contract === demo.assets.pool) return 'pool';
  return Object.keys(demo.policies).find((name) => demo.policies[name] === contract) ?? null;
}

async function runLive(name, id, server, isCurrent) {
  const { account, rule } = demo.accounts[name];
  const recorded = demo.recorded[name][id];
  show(name, { state: 'busy', title: 'Asking the network…', detail: 'Signing as the bot. The call is simulated, nothing is sent.' });
  try {
    const { contract, ...result } = await simulateCall(server, sdk, {
      call: demo.calls[id], account, ruleId: rule, verifier: demo.verifier, pool: demo.assets.pool, assets: demo.assets,
    });
    if (!isCurrent()) return;
    const live = { ...result, by: refusedBy(contract, account), live: true };
    const same = live.passed === recorded.passed && live.by === recorded.by && (live.code ?? null) === recorded.code;
    show(name, { ...outcome(id, live), live: true }, el('b', { class: 'live' }, 'Simulated'), ' ', el('span', {}, `at ledger ${live.ledger.toLocaleString('en-US')}, nothing sent, ${same ? 'same outcome as' : 'different outcome from'} `, txLink(recorded.hash)));
  } catch (error) {
    if (isCurrent()) showRecorded(name, id, el('span', { class: 'failed' }, `Could not simulate it: ${reason(error)}.`));
  }
}

const chosen = () => form.elements.call.value;
const run = runner(form.querySelector('.go'), 'Running…');

form.addEventListener('change', () => {
  shown += 1;
  run.cancel();
  for (const name of names) showRecorded(name, chosen());
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (run.busy()) return;
  shown += 1;
  const mine = shown;
  const server = new sdk.rpc.Server('https://soroban-testnet.stellar.org');
  run(() => Promise.all(names.map((name) => runLive(name, chosen(), server, () => mine === shown))));
});
