// "Try it on your own": an account is checked as it is; an unsigned permission change is previewed on its account.
import { audit } from '../live/audit.mjs';
import { ContractError, NotAnAccount, readAccount } from '../live/chain.mjs';
import { NotAChange, preview } from '../live/preview.mjs';
import { answer, short } from './answer.js';
import { demo, demoKey, el, reason, runner } from './dom.js';

const sdk = window.StellarSdk;
const form = document.getElementById('ask');
const report = document.getElementById('report');
const samples = [...document.querySelectorAll('[data-account]')];
const example = document.querySelector('[data-example]');

const share = (account, key) => history.replaceState(null, '', `?account=${account}${key ? `&key=${key}` : ''}`);
const say = (title, text) => report.replaceChildren(el('h3', {}, title), el('p', {}, text));
const counted = (number) => `${number} problem${number === 1 ? '' : 's'}`;

function showAccount(state, key = null) {
  const result = audit(state, { key });
  const { permissions: { read, total }, ledgers } = result;
  const scope = `${short(state.account)}: read ${read} of ${total} permissions at ledger ${ledgers.to.toLocaleString('en-US')}.`;
  const choose = (choice) => { share(state.account, choice); showAccount(state, choice); };
  report.replaceChildren(...answer(result, key, choose, el('p', { class: 'scope' }, scope)));
}

function showChange({ account, adds, id, then, appears, goes }, key, choose) {
  const what = `Permission ${id} would be ${adds ? 'added to' : 'removed from'} ${short(account)}. Only the change was simulated, not the fee, expiry or signatures of the transaction, and nothing was sent.`;
  const effect = [appears.length && `creates ${counted(appears.length)}`, goes.length && `solves ${counted(goes.length)}`].filter(Boolean).join(' and ');
  report.replaceChildren(...answer(
    then, key, choose, el('p', { class: 'scope' }, what),
    el('p', { class: 'effect' }, effect ? `Signing this ${effect}.` : 'Signing this creates no new problem that these checks can find.'),
  ));
}

function showFailure(error) {
  if (error instanceof NotAnAccount) return say('Not a smart account we can read', 'No OpenZeppelin smart account answers at this address on testnet.');
  if (error instanceof NotAChange) return say('Nothing to preview', `${error.message[0].toUpperCase()}${error.message.slice(1)}.`);
  if (error instanceof ContractError) return say('The account would refuse this change', `The network answered with ${error.message}.`);
  return say('Could not check', `Because ${reason(error)}. Try again in a moment.`);
}

async function read(server, subject, key, link) {
  if (!sdk.StrKey.isValidContract(subject)) {
    history.replaceState(null, '', location.pathname); // a transaction is too long to share as a link
    const change = await preview(server, sdk, subject, { key });
    return () => showChange(change, key, (choice) => check(subject, { key: choice }));
  }
  if (link) share(subject, key);
  const state = await readAccount(server, sdk, subject);
  const known = state.rules.some(({ signers }) => signers.some(({ publicKey }) => publicKey === key));
  return () => showAccount(state, known ? key : null);
}

const run = runner(form.querySelector('button'), 'Checking…');
function check(subject, { key = null, link = true } = {}) {
  form.elements.subject.value = subject;
  for (const sample of samples) sample.setAttribute('aria-pressed', String(sample.dataset.account === subject));
  example.setAttribute('aria-pressed', String(demo.examples.open === subject));
  run(async (isCurrent) => {
    if (/^[A-Z2-7]{1,60}$/.test(subject) && !sdk.StrKey.isValidContract(subject)) {
      say('That is not a contract address', 'A smart account address starts with C and has 56 characters.');
      return;
    }
    report.replaceChildren(el('p', {}, 'Reading every permission from testnet…'));
    try {
      const showIt = await read(new sdk.rpc.Server('https://soroban-testnet.stellar.org'), subject, key, link);
      if (isCurrent()) showIt();
    } catch (error) { if (isCurrent()) showFailure(error); }
  });
}

form.addEventListener('submit', (event) => { event.preventDefault(); check(form.elements.subject.value.trim()); });
for (const sample of samples) sample.addEventListener('click', () => check(sample.dataset.account, { key: demoKey }));
example.addEventListener('click', () => check(demo.examples.open, { key: demoKey }));

// A shared link checks its account; otherwise our first example runs when it comes into view.
const shared = new URLSearchParams(location.search);
if (shared.get('account')) {
  check(shared.get('account'), { key: shared.get('key') });
  document.getElementById('check').scrollIntoView();
} else {
  const seen = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    seen.disconnect();
    if (!form.elements.subject.value) check(samples[0].dataset.account, { key: demoKey, link: false });
  });
  seen.observe(report);
}
