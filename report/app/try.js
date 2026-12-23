// Five calls, two accounts. Choosing a call shows what was recorded; "Simulate on testnet" signs it with the public demo key and simulates it.
import { simulateCall } from '../live/attack.mjs';
import { el, reason, runner, txLink } from './dom.js';
import { GATE_SAYS, moneySays, outcome } from './outcomes.js';

const sdk = window.StellarSdk;
const demo = JSON.parse(document.getElementById('demo').textContent);
const form = document.getElementById('try');
const names = Object.keys(demo.accounts);
let shown = 0; // a newer choice makes answers to an older one void

function show(name, { state, title, detail, chip = '', live = false }, ...source) {
  const scene = document.getElementById(name);
  const set = (selector, text) => { scene.querySelector(selector).textContent = text; };
  scene.dataset.state = 'still';
  void scene.offsetWidth; // restarts the animation when the same state comes back
  scene.dataset.state = state;
  set('.coin', chip);
  set('.gate span', GATE_SAYS[state] ?? '');
  set('.vault span', moneySays(state, live));
  set('.verdict', title);
  set('.detail', detail);
  scene.querySelector('.source').replaceChildren(...source);
}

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
  for (const name of names) showRecorded(name, chosen());
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  shown += 1;
  const mine = shown;
  const server = new sdk.rpc.Server('https://soroban-testnet.stellar.org');
  run(() => Promise.all(names.map((name) => runLive(name, chosen(), server, () => mine === shown))));
});
