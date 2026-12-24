// "Someone asks you to sign": previews the chosen change to our guarded account and draws it before and after.
import { preview } from '../live/preview.mjs';
import { demo, demoKey, el, reason, runner } from './dom.js';
import { CHANGES, NOW } from './outcomes.js';
import { show } from './scene.js';

const sdk = window.StellarSdk;
const form = document.getElementById('sign');
const signed = document.getElementById('signed');
const busy = { state: 'busy', title: 'Asking the network…', detail: 'It runs the change against the account as it is now. Nothing is sent.' };
const badge = (kind, text) => [el('b', { class: 'live' }, kind), ' ', el('span', {}, text)];

// The pictures describe our own account. If it no longer looks like them, say so instead of drawing them.
function fits({ now, then }, expected) {
  if (now.unknown.length || then.unknown.length || now.findings.length || now.keys.length !== 1) return false;
  const [one, ...more] = now.keys[0].permissions;
  const guarded = !more.length && one.reach === 'narrow' && one.alone && !one.expired && /claim rewards.*withdraw its deposit/.test(one.may);
  return guarded && then.keys[0].permissions.length === 2 && Boolean(then.findings.length) === (expected.state === 'taken');
}

const run = runner(form.querySelector('.go'), 'Checking…');
function start() {
  const id = form.elements.change.value;
  const change = CHANGES[id];
  signed.dataset.gate = change.icon;
  signed.querySelector('.does').textContent = change.note;
  document.getElementById('happened').hidden = id !== 'open';
  run(async (isCurrent) => {
    show('now', busy);
    show('signed', busy);
    try {
      const answer = await preview(new sdk.rpc.Server('https://soroban-testnet.stellar.org'), sdk, demo.examples[id], { key: demoKey });
      if (!isCurrent()) return;
      const ledger = answer.now.ledgers.to.toLocaleString('en-US');
      if (!fits(answer, change.after)) throw new Error('our test account has changed since this page was made');
      show('now', NOW, ...badge('Checked', `at ledger ${ledger}: no problem found`));
      show('signed', { ...change.after, live: true }, ...badge('Previewed', `at ledger ${ledger}, nothing sent: ${answer.appears.length || 'no'} new problem${answer.appears.length === 1 ? '' : 's'}`));
    } catch (error) {
      if (!isCurrent()) return;
      for (const name of ['now', 'signed']) show(name, { state: 'other', title: 'Could not preview it', detail: `Because ${reason(error)}. Try again in a moment.` });
    }
  });
}

form.addEventListener('change', start);
form.addEventListener('submit', (event) => { event.preventDefault(); start(); });
