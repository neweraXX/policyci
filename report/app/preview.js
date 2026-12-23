// "What changes if you sign?": previews a transaction that adds or removes a permission.
import { ContractError, NotAnAccount } from '../live/chain.mjs';
import { NotAChange, preview } from '../live/preview.mjs';
import { answer, short } from './answer.js';
import { demo, demoKey, el, reason, runner } from './dom.js';

const sdk = window.StellarSdk;
const form = document.getElementById('before');
const report = document.getElementById('after');
const examples = [...document.querySelectorAll('[data-example]')];

const counted = (number) => `${number} problem${number === 1 ? '' : 's'}`;

function showChange({ account, adds, id, then, appears, goes, encoded }, key) {
  const what = `Permission ${id} would be ${adds ? 'added to' : 'removed from'} ${short(account)}. Only the change was simulated, not the fee, expiry or signatures of the transaction, and nothing was sent.`;
  const effect = [appears.length && `creates ${counted(appears.length)}`, goes.length && `solves ${counted(goes.length)}`].filter(Boolean).join(' and ');
  report.replaceChildren(...answer(
    then, key, (choice) => load(encoded, choice), el('p', { class: 'scope' }, what),
    el('p', { class: 'effect' }, effect ? `Signing this ${effect}.` : 'Signing this creates no new problem that these checks can find.'),
  ));
}

function showFailure(error) {
  const [title, text] = error instanceof NotAChange || error instanceof NotAnAccount ? ['Nothing to preview', `${error.message[0].toUpperCase()}${error.message.slice(1)}.`]
    : error instanceof ContractError ? ['The account would refuse this change', `The network answered with ${error.message}.`]
      : ['Could not preview', `Because ${reason(error)}. Try again in a moment.`];
  report.replaceChildren(el('h3', {}, title), el('p', {}, text));
}

const run = runner(form.querySelector('button'), 'Previewing…');
function load(encoded, key = null) {
  form.elements.transaction.value = encoded;
  for (const example of examples) example.setAttribute('aria-pressed', String(demo.examples[example.dataset.example] === encoded));
  run(async (isCurrent) => {
    report.replaceChildren(el('p', {}, 'Running the change on testnet without sending it…'));
    try {
      const change = await preview(new sdk.rpc.Server('https://soroban-testnet.stellar.org'), sdk, encoded, { key });
      if (isCurrent()) showChange({ ...change, encoded }, key);
    } catch (error) { if (isCurrent()) showFailure(error); }
  });
}

form.addEventListener('submit', (event) => { event.preventDefault(); load(form.elements.transaction.value.trim()); });
for (const example of examples) example.addEventListener('click', () => load(demo.examples[example.dataset.example], demoKey));
