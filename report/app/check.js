// "What can your bot do?": reads an account and shows what `make check` would say, for all its keys or for the bot's.
import { audit, describe } from '../live/audit.mjs';
import { NotAnAccount, readAccount } from '../live/chain.mjs';
import { el, reason, runner } from './dom.js';

const sdk = window.StellarSdk;
const { bot } = JSON.parse(document.getElementById('demo').textContent);
const demoKey = Array.from(sdk.StrKey.decodeEd25519PublicKey(bot), (byte) => byte.toString(16).padStart(2, '0')).join('');
const form = document.getElementById('ask');
const report = document.getElementById('report');
const samples = [...document.querySelectorAll('[data-account]')];
const short = (key) => (key.length > 20 ? `${key.slice(0, 8)}…${key.slice(-4)}` : key);
const list = (kind, title, items) => (items.length ? el('div', { class: kind }, el('h4', {}, title), el('ul', {}, ...items.map((text) => el('li', {}, text)))) : null);

function button(text, onClick) {
  const node = el('button', { type: 'button', class: 'pick' }, text);
  node.addEventListener('click', onClick);
  return node;
}

function headline({ findings, unknown }, key) {
  const count = `${findings.length} problem${findings.length === 1 ? '' : 's'} found`;
  const found = findings.length ? (key && 'This key can do too much') || count : 'No problem found by these checks';
  return el('h3', { class: findings.length ? 'bad' : unknown.length ? '' : 'ok' }, unknown.length ? `${found}, but the check is incomplete` : found);
}

function keyBlock({ key, permissions }, action) {
  const rows = permissions.map((item) => el('li', {}, el('span', {}, item.name, el('small', {}, `Permission ${item.id}`)), el('span', {}, `${describe(item)}.`)));
  return el('div', { class: 'key' }, el('div', { class: 'key-head' }, el('h4', {}, 'Key ', el('code', { title: key }, short(key))), action), el('ul', {}, ...rows));
}

/** Without a key, full control is listed but not reported, since it may be the owner's. So ask which key is the bot's. */
function showReport(state, key = null) {
  const result = audit(state, { key });
  const { permissions: { read, total }, ledgers } = result;
  const choose = (choice) => { share(state.account, choice); showReport(state, choice); };
  const scope = `${short(state.account)}: read ${read} of ${total} permissions at ledger ${ledgers.to}.`;
  report.replaceChildren(...[
    headline(result, key), el('p', { class: 'scope' }, scope),
    key ? null : el('p', { class: 'which' }, 'Which key is the bot’s? Pick it below for an exact answer. A key with full control is only reported once you say it is the bot’s.'),
    list('problems', 'What looks wrong', result.findings.map(({ text }) => text)), list('unknown', 'Not judged', result.unknown),
    ...result.keys.map((item) => keyBlock(item, key ? button('Show all keys', () => choose(null)) : button('This is the bot’s key', () => choose(item.key)))),
  ].filter(Boolean));
}

const share = (account, key) => history.replaceState(null, '', `?account=${account}${key ? `&key=${key}` : ''}`);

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
