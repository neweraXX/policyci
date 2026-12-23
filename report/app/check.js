// "What can your bot do?": reads any account and shows what `make check` would say.
import { audit, describe } from '../live/audit.mjs';
import { NotAnAccount, readAccount } from '../live/chain.mjs';
import { el, reason, runner } from './dom.js';

const sdk = window.StellarSdk;
const form = document.getElementById('ask');
const report = document.getElementById('report');
const samples = [...document.querySelectorAll('[data-account]')];
const short = (key) => (key.length > 20 ? `${key.slice(0, 8)}…${key.slice(-4)}` : key);
const list = (kind, title, items) => (items.length ? el('div', { class: kind }, el('h4', {}, title), el('ul', {}, ...items.map((text) => el('li', {}, text)))) : null);

function headline({ findings, unknown }) {
  const problems = findings.length ? `${findings.length} problem${findings.length === 1 ? '' : 's'} found` : 'No problem found by these checks';
  return el('h3', { class: findings.length ? 'bad' : unknown.length ? '' : 'ok' }, unknown.length ? `${problems}, but the check is incomplete` : problems);
}

function keyBlock({ key, permissions }) {
  const rows = permissions.map((item) => el('li', {}, el('span', {}, item.name, el('small', {}, `Permission ${item.id}`)), el('span', {}, `${describe(item)}.`)));
  return el('div', { class: 'key' }, el('h4', {}, 'Key ', el('code', { title: key }, short(key))), el('ul', {}, ...rows));
}

function showReport(result) {
  const { permissions: { read, total }, ledgers } = result;
  report.replaceChildren(...[
    headline(result), el('p', { class: 'scope' }, `${short(result.account)}: read ${read} of ${total} permissions at ledger ${ledgers.to}.`),
    list('problems', 'What looks wrong', result.findings.map(({ text }) => text)), list('unknown', 'Not judged', result.unknown),
    ...result.keys.map(keyBlock),
  ].filter(Boolean));
}

function showFailure(error) {
  const [title, text] = error instanceof NotAnAccount
    ? ['Not a smart account we can read', 'No OpenZeppelin smart account answers at this address on testnet.']
    : ['Could not check', `Because ${reason(error)}. Try again in a moment.`];
  report.replaceChildren(el('h3', {}, title), el('p', {}, text));
}

const run = runner(form.querySelector('button'), 'Checking…');
function check(account, { share = true } = {}) {
  form.elements.account.value = account;
  for (const button of samples) button.setAttribute('aria-pressed', String(button.dataset.account === account));
  run(async (isCurrent) => {
    if (!sdk.StrKey.isValidContract(account)) {
      report.replaceChildren(el('h3', {}, 'That is not a contract address'), el('p', {}, 'A smart account address starts with C and has 56 characters.'));
      return;
    }
    if (share) history.replaceState(null, '', `?account=${account}`);
    report.replaceChildren(el('p', {}, 'Reading every permission from testnet…'));
    try {
      const state = await readAccount(new sdk.rpc.Server('https://soroban-testnet.stellar.org'), sdk, account);
      if (isCurrent()) showReport(audit(state));
    } catch (error) { if (isCurrent()) showFailure(error); }
  });
}

form.addEventListener('submit', (event) => { event.preventDefault(); check(form.elements.account.value.trim()); });
for (const button of samples) button.addEventListener('click', () => check(button.dataset.account));

// A shared link checks its account; otherwise our first example runs when it comes into view.
const shared = new URLSearchParams(location.search).get('account');
if (shared) {
  check(shared);
  document.getElementById('check').scrollIntoView();
} else {
  const seen = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    seen.disconnect();
    if (!form.elements.account.value) check(samples[0].dataset.account, { share: false });
  });
  seen.observe(report);
}
