// "What can your bot do?": reads an account and shows what `make check` would say, for all its keys or for the bot's.
import { audit } from '../live/audit.mjs';
import { NotAnAccount, readAccount } from '../live/chain.mjs';
import { answer, short } from './answer.js';
import { demoKey, el, reason, runner } from './dom.js';

const sdk = window.StellarSdk;
const form = document.getElementById('ask');
const report = document.getElementById('report');
const samples = [...document.querySelectorAll('[data-account]')];

const share = (account, key) => history.replaceState(null, '', `?account=${account}${key ? `&key=${key}` : ''}`);

function showReport(state, key = null) {
  const result = audit(state, { key });
  const { permissions: { read, total }, ledgers } = result;
  const scope = `${short(state.account)}: read ${read} of ${total} permissions at ledger ${ledgers.to}.`;
  const choose = (choice) => { share(state.account, choice); showReport(state, choice); };
  report.replaceChildren(...answer(result, key, choose, el('p', { class: 'scope' }, scope)));
}

function showFailure(error) {
  const [title, text] = error instanceof NotAnAccount
    ? ['Not a smart account we can read', 'No OpenZeppelin smart account answers at this address on testnet.']
    : ['Could not check', `Because ${reason(error)}. Try again in a moment.`];
  report.replaceChildren(el('h3', {}, title), el('p', {}, text));
}

const run = runner(form.querySelector('button'), 'Checking…');
function check(account, { key = null, link = true } = {}) {
  form.elements.account.value = account;
  for (const sample of samples) sample.setAttribute('aria-pressed', String(sample.dataset.account === account));
  run(async (isCurrent) => {
    if (!sdk.StrKey.isValidContract(account)) {
      report.replaceChildren(el('h3', {}, 'That is not a contract address'), el('p', {}, 'A smart account address starts with C and has 56 characters.'));
      return;
    }
    if (link) share(account, key);
    report.replaceChildren(el('p', {}, 'Reading every permission from testnet…'));
    try {
      const state = await readAccount(new sdk.rpc.Server('https://soroban-testnet.stellar.org'), sdk, account);
      const known = state.rules.some(({ signers }) => signers.some(({ publicKey }) => publicKey === key));
      if (isCurrent()) showReport(state, known ? key : null);
    } catch (error) { if (isCurrent()) showFailure(error); }
  });
}

form.addEventListener('submit', (event) => { event.preventDefault(); check(form.elements.account.value.trim()); });
for (const sample of samples) sample.addEventListener('click', () => check(sample.dataset.account, { key: demoKey }));

// A shared link checks its account; otherwise our first example runs when it comes into view.
const shared = new URLSearchParams(location.search);
if (shared.get('account')) {
  check(shared.get('account'), { key: shared.get('key') });
  document.getElementById('check').scrollIntoView();
} else {
  const seen = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    seen.disconnect();
    if (!form.elements.account.value) check(samples[0].dataset.account, { key: demoKey, link: false });
  });
  seen.observe(report);
}
