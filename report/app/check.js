// "Try it on your own": an account is checked as it is; an unsigned permission change is previewed on its account.
import { audit } from '../live/audit.mjs';
import { ContractError, NotAnAccount, readAccount } from '../live/chain.mjs';
import { NETWORKS, NotAsked, onNetworks } from '../live/networks.mjs';
import { NotAChange, preview } from '../live/preview.mjs';
import { answer, short } from './answer.js';
import { demo, demoKey, el, reason, runner } from './dom.js';
import { effect } from './summary.js';

const sdk = window.StellarSdk;
const form = document.getElementById('ask');
const report = document.getElementById('report');
const field = form.elements.subject;
const fieldError = document.getElementById('subject-error');
const samples = [...document.querySelectorAll('[data-account]')];
const example = document.querySelector('[data-example]');

const share = (account, key) => history.replaceState(null, '', `?account=${account}${key ? `&key=${key}` : ''}`);
const say = (title, text) => report.replaceChildren(el('h3', {}, title), el('p', {}, text));
// Drawing the answer again removes the button that was just pressed. Its key gets the focus back, unless the reader has moved on.
function refocus(key) {
  if (document.activeElement !== document.body) return;
  const block = [...report.querySelectorAll('.key')].find((node) => node.querySelector('code').title === key);
  block?.querySelector('.pick').focus({ preventScroll: true });
}

// Which networks were asked, and what each one said. A network that was not heard is never said to have no such account.
const nets = document.getElementById('nets');
const SAYS = { idle: '', asking: 'looking…', found: 'found here', none: 'not here', silent: 'no answer', skipped: 'not needed' };
function showNetworks(states = {}) {
  for (const node of nets.querySelectorAll('[data-net]')) {
    const state = states[node.dataset.net] ?? 'idle';
    node.dataset.state = state;
    node.querySelector('small').textContent = SAYS[state];
  }
}
const all = (names, state) => Object.fromEntries(names.map((name) => [name, state]));
const asked = (states) => showNetworks({ ...all(Object.keys(NETWORKS), 'skipped'), ...states });

function showAccount(state, network, key = null) {
  const result = audit(state, { key });
  const { permissions: { read, total } } = result;
  const choose = (choice) => { share(state.account, choice); showAccount(state, network, choice); refocus(choice ?? key); };
  const mine = result.keys[0]?.permissions.length;
  const scope = `${read} of ${total} permissions read${key ? `, this key is on ${mine}` : ''}`;
  report.replaceChildren(...answer(result, { key, choose, network, scope }));
}

function showChange(change, network, key, choose) {
  const { account, adds, id, then } = change;
  const what = `Permission ${id} would be ${adds ? 'added to' : 'removed from'} ${short(account)} on ${network}. Only the change was simulated, not the fee, expiry or signatures of the transaction, and nothing was sent.`;
  report.replaceChildren(
    ...answer(then, { key, choose, network, scope: 'if you sign', effect: effect(change), added: adds ? id : null }),
    el('p', { class: 'caveat' }, what),
  );
}

/** What is wrong with the text itself, and what to paste instead. Null when it is worth asking the network. */
function problemWith(subject) {
  if (!subject) return ['Nothing to check yet', 'Paste an account address or an unsigned transaction, or pick one of ours below.'];
  if (sdk.StrKey.isValidEd25519PublicKey(subject)) return ['That is a key, not a contract address', 'Paste the address of the smart account it signs for. It starts with C.'];
  if (/^[A-Z2-7]{1,60}$/.test(subject) && !sdk.StrKey.isValidContract(subject)) return ['That is not a contract address', 'A smart account address starts with C and has 56 characters. Check that you copied all of it.'];
  return null;
}

function markField(text) {
  fieldError.textContent = text;
  fieldError.hidden = !text;
  if (text) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
}

function showFailure(error, networks) {
  if (error instanceof NotAnAccount) asked(all(networks, 'none'));
  else if (error instanceof NotAsked) asked({ ...all(error.without, 'none'), ...all(error.networks, 'silent') });
  else showNetworks();
  if (error instanceof NotAnAccount) {
    const text = `No OpenZeppelin smart account answers at this address on ${networks.join(' or ')}.`;
    markField(`${text} Check that you copied the account, not a token or another contract.`);
    return say('Not a smart account we can read', text);
  }
  if (error instanceof NotAChange) {
    const text = `${error.message[0].toUpperCase()}${error.message.slice(1)}.`;
    markField(`${text} Paste an address that starts with C, or a transaction in base64 XDR that adds or removes one permission.`);
    return say('Nothing to preview', text);
  }
  if (error instanceof ContractError) return say('The account would refuse this change', `The network answered with ${error.message}.`);
  if (error instanceof NotAsked) {
    const elsewhere = error.without.length ? ` There is no such account on ${error.without.join(' or ')}.` : '';
    return say('Could not check', `Could not read ${error.networks.join(' or ')}, because ${reason(error.cause)}.${elsewhere} Try again in a moment.`);
  }
  return say('Could not check', `Because ${reason(error)}. Try again in a moment.`);
}

async function read(subject, { key, link, networks }) {
  const ask = (question) => onNetworks((url) => question(new sdk.rpc.Server(url)), networks);
  if (!sdk.StrKey.isValidContract(subject)) {
    history.replaceState(null, '', location.pathname); // a transaction is too long to share as a link
    const { network, value: change } = await ask((server) => preview(server, sdk, subject, { key }));
    return { network, showIt: () => showChange(change, network, key, (choice) => check(subject, { key: choice, pressed: choice ?? key, networks: [network] })) };
  }
  if (link) share(subject, key);
  const { network, value: state } = await ask((server) => readAccount(server, sdk, subject));
  const known = state.rules.some(({ signers }) => signers.some(({ publicKey }) => publicKey === key));
  return { network, showIt: () => showAccount(state, network, known ? key : null) };
}

const run = runner(form.querySelector('button'), 'Checking…');
function check(subject, { key = null, link = true, pressed = null, networks = Object.keys(NETWORKS) } = {}) {
  field.value = subject;
  markField('');
  for (const sample of samples) sample.setAttribute('aria-pressed', String(sample.dataset.account === subject));
  example.setAttribute('aria-pressed', String(demo.examples.open === subject));
  const problem = problemWith(subject);
  if (problem) {
    run.cancel();
    showNetworks();
    markField(problem.join('. '));
    say(...problem);
    return;
  }
  run(async (isCurrent) => {
    report.replaceChildren(el('p', {}, `Reading every permission from ${networks.join(' and ')}…`));
    asked(all(networks, 'asking'));
    try {
      const { network, showIt } = await read(subject, { key, link, networks });
      if (!isCurrent()) return;
      showIt();
      asked({ ...all(networks, 'idle'), [network]: 'found' });
      if (pressed) refocus(pressed);
    } catch (error) { if (isCurrent()) showFailure(error, networks); }
  });
}

form.addEventListener('submit', (event) => { event.preventDefault(); if (!run.busy()) check(field.value.trim()); });
field.addEventListener('input', () => markField(''));
const OURS = { key: demoKey, networks: ['testnet'] };
for (const sample of samples) sample.addEventListener('click', () => check(sample.dataset.account, OURS));
example.addEventListener('click', () => check(demo.examples.open, OURS));

// A shared link checks its account; otherwise our first example runs when it comes into view.
const shared = new URLSearchParams(location.search);
if (shared.get('account')) {
  check(shared.get('account'), { key: shared.get('key') });
  document.getElementById('check').scrollIntoView();
} else {
  const seen = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    seen.disconnect();
    if (!field.value) check(samples[0].dataset.account, { ...OURS, link: false });
  });
  seen.observe(report);
}
