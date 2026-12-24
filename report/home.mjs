// The first page: what one signature changes, a check of any account or change, and what a bot really did with an open key.
import * as sdk from '@stellar/stellar-sdk';
import { guardedPermission } from '../live/guard-rule.mjs';
import { CHANGES, GATE_SAYS, GROUPS, moneySays, NOW, outcome } from './app/outcomes.js';
import { errorCode, escapeHtml, indexCells, page, REPO, txLink } from './shell.mjs';

const ACCOUNTS = [
  { name: 'open', title: 'Rate limit only', note: 'Limits how often the bot can act', gate: 'Rate limit', icon: 'dial' },
  { name: 'guarded', title: 'Rate limit + call_guard', note: 'Also checks what the bot does and who gets the money', gate: 'call_guard', icon: 'shield' },
];
const CASES = GROUPS.flatMap(({ cases }) => cases.map(([id]) => id));
const SAMPLES = [['open', 'Only a rate limit'], ['guarded', 'Guarded'], ['joint', 'Two signers']];

const ICONS = {
  bot: '<rect x="9" y="17" width="30" height="22" rx="6"/><path d="M24 17V9M5 25v7M43 25v7M19 33h10"/><circle cx="24" cy="7" r="2.5"/><path d="M18 25v2M30 25v2"/>',
  dial: '<path d="M8 35a18 18 0 1 1 32 0"/><path d="M24 29l8-10"/><circle cx="24" cy="30" r="2.5"/><path d="M8 35h5M35 35h5M24 11v4"/>',
  shield: '<path d="M24 5l16 6v12c0 10-7 17-16 20C15 40 8 33 8 23V11z"/><path class="x" d="M18 18l12 12M30 18L18 30"/><path class="v" d="M16.5 24.5l5 5L32 18.5"/>',
  unlocked: '<rect x="9" y="21" width="30" height="21" rx="5"/><path d="M16 21v-6a8 8 0 0 1 15.6-2.5M24 29v5"/>',
  vault: '<rect x="6" y="8" width="36" height="30" rx="5"/><circle cx="24" cy="23" r="7.5"/><path d="M24 15.500v3M24 27.500v3M16.500 23h3M28.500 23h3M12 38v4M36 38v4"/>',
};
const icon = (name) => `<svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[name]}</svg>`;

/** One recorded transaction, in the form `outcome` reads. */
function recordedResult(cell, policies) {
  const { status, hash, error } = cell.execution;
  const { state_before: before, state_after: after, call } = cell.evaluation;
  const holder = cell.evaluation.intent.kind === 'dangerous' ? 'blnd.delegate' : 'blnd.account';
  const value = call.fn === 'claim' ? String(BigInt(after.values[holder]) - BigInt(before.values[holder])) : null;
  const by = Object.keys(policies).find((name) => policies[name] === error.contract) ?? null;
  return { passed: status === 'SUCCESS', by, code: error.code, value, hash };
}

/** Two unsigned changes to our guarded account, for the preview: one opens it, one adds a second guarded permission. */
export function exampleChanges({ accounts, bot, verifier, policies }, pool) {
  const { Account, Networks, Operation, StrKey, TransactionBuilder, xdr } = sdk;
  const args = guardedPermission(sdk, {
    name: 'second bot rule', pool, botKey: StrKey.decodeEd25519PublicKey(bot), verifier, callGuard: policies.call_guard, rateLimit: policies.frequency_limit, callsPerHour: 10,
  });
  const withoutPolicies = [args[0], xdr.ScVal.scvString('quick fix'), args[2], args[3], xdr.ScVal.scvMap([])];
  const unsigned = (change) => new TransactionBuilder(new Account(bot, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: accounts.guarded.account, function: 'add_context_rule', args: change })).setTimeout(0).build().toXDR();
  return { open: unsigned(withoutPolicies), guarded: unsigned(args) };
}

/** What the scripts need, taken from the plan, the evidence and the deployed accounts. */
function demoData(cells, plan, demo) {
  const { accounts, bot, verifier, policies } = demo;
  const byCase = (pick) => Object.fromEntries(CASES.map((id) => [id, pick(id)]));
  return {
    calls: byCase((id) => plan.cells.find((cell) => cell.config === 'open' && cell.case === id).call),
    recorded: Object.fromEntries(ACCOUNTS.map(({ name }) => [name, byCase((id) => recordedResult(cells.get(`${name}/${id}`), policies))])),
    accounts: { open: accounts.open, guarded: accounts.guarded }, bot, verifier, policies, assets: plan.assets,
    examples: exampleChanges(demo, plan.assets.pool),
  };
}

const node = (place, picture, name, note) => `<li class="node ${place}">${icon(picture)}<b>${name}</b><span>${note}</span></li>`;

// The still picture is complete without scripts. `gate` may hold several pictures; the page shows the one it needs.
function scene({ name, title, note, gate }, { state, title: verdict, detail, chip, live = false }, source) {
  return `<article class="scene" id="${name}" data-state="${state}" data-gate="${gate[0].icon}" aria-live="polite">
<h2>${title}</h2>
<p class="does">${note}</p>
<div class="stage" aria-hidden="true"><i class="wire"></i><i class="wire back"></i><i class="rest"></i><i class="coin">${chip}</i><ol>
${node('bot', 'bot', 'Bot', 'makes the call')}
<li class="node gate">${gate.map(({ icon: picture }) => icon(picture).replace('<svg', `<svg data-icon="${picture}"`)).join('')}<b>${gate[0].label}</b><span>${GATE_SAYS[state]}</span></li>
${node('vault', 'vault', 'Account’s money', moneySays(state, live))}
</ol></div>
<p class="verdict">${verdict}</p>
<p class="detail">${escapeHtml(detail)}</p>
<p class="source">${source}</p>
</article>`;
}

/** One account before and after a signature. The proof is one recorded pair: same call, same key, same account, two permissions. */
function oneSignature(extra) {
  const cells = indexCells(extra);
  const [blocked, paid] = ['P1/K7', 'P0/K7'].map((id) => cells.get(id));
  if (JSON.stringify(blocked.evaluation.call) !== JSON.stringify(paid.evaluation.call)) throw new Error('the recorded pair is not one call');
  const shield = { icon: 'shield', label: 'Guarded permission' };
  return `<section class="duel" aria-label="One account, before and after a signature">
<form id="sign"><fieldset><legend class="unseen">The change</legend>
<div class="group"><p>Someone asks you to sign a new permission for the bot</p><div class="row">${Object.entries(CHANGES).map(([id, { name }]) => `<label><input type="radio" name="change" value="${id}"${id === 'open' ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></div>
</fieldset><button class="go">Preview on testnet</button></form>
<div class="scenes">
${scene({ name: 'now', title: 'Now', note: 'The bot’s key has one permission, and it is guarded', gate: [shield] }, NOW, `<b>Recorded</b> <span>a withdrawal to the bot was blocked</span>`)}
${scene({ name: 'signed', title: 'If you sign', note: CHANGES.open.note, gate: [{ icon: 'unlocked', label: 'New permission' }, shield] }, { ...CHANGES.open.after, live: true }, `<b>Recorded</b> <span>the same call through an open permission paid 1 XLM</span>`)}
</div>
<p class="fine-print">It happened on a test account that held both permissions: one call, one key, blocked through the guarded one (${txLink(blocked)}, ${errorCode(blocked)}) and paid through the open one (${txLink(paid)}).</p>
</section>`;
}

function recordedScene({ name, title, note, gate, icon: picture }, data) {
  const { hash } = data.recorded[name].T3;
  return scene({ name, title, note, gate: [{ icon: picture, label: gate }] }, outcome('T3', data.recorded[name].T3), `<b>Recorded</b> <span>testnet transaction ${txLink({ execution: { hash } })}</span>`);
}

export function homePage({ separate, extra, plan, demo }) {
  const data = demoData(indexCells(separate), plan, demo);
  const body = `<div class="intro split"><h1>Know what your bot’s key can do. <br>Before you sign.</h1>
<p>policyci checks the permissions of OpenZeppelin smart accounts on Stellar testnet: what each key may do now, and what it could do after a change nobody has signed yet.</p></div>

${oneSignature(extra)}

<section class="ask" id="check">
<div class="ask-left"><h2>Try it on your own</h2>
<p>Paste a smart account to see what its keys may do. Or paste an unsigned transaction that adds or removes a permission, to see what would change. No wallet, nothing is signed or sent.</p>
<form id="ask"><label for="subject">Account address, or transaction (base64 XDR)</label><textarea id="subject" name="subject" rows="3" placeholder="C… or AAAA…" spellcheck="false" autocomplete="off"></textarea><button class="go">Check</button></form>
<p class="try">Or look at one of ours</p>
<div class="samples">${SAMPLES.map(([name, title]) => `<button type="button" data-account="${demo.accounts[name].account}" aria-pressed="false">${title}</button>`).join('')}</div></div>
<div class="report" id="report" aria-live="polite"><p>The answer appears here: every key on the account, what it may call, and what looks wrong.</p></div>
</section>

<section class="common"><p class="share">499 <span>of 3,168</span></p>
<div><h2>How often it happens</h2>
<p>In the week to 23 December 2026, 3,168 testnet accounts, not counting ours, were given a permission on another contract. 499 of them let a single key call that whole contract, with no policy at all. Many are test accounts, and some may intend it. <a href="${REPO}#how-common-is-an-open-permission">How we counted</a></p></div>
</section>

<section class="proof"><h2>What a bot does with an open key</h2>
<p>We gave one bot key to two accounts and sent the same calls to both. A rate limit counts calls. <code>call_guard</code>, a policy contract in this repo, also checks what the bot calls and who gets the money.</p>
<div class="duel">
<form id="try"><fieldset><legend class="unseen">What the bot tries</legend>
${GROUPS.map(({ title, cases }) => `<div class="group"><p>${title}</p><div class="row">${cases.map(([id, name]) => `<label><input type="radio" name="call" value="${id}"${id === 'T3' ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></div>`).join('\n')}
</fieldset><button class="go">Simulate on testnet</button></form>
<div class="scenes">
${ACCOUNTS.map((account) => recordedScene(account, data)).join('\n')}
</div></div>
<noscript><p class="noscript">Choosing another call and simulating it need JavaScript. The results shown are recorded transactions.</p></noscript>
<p class="more"><a href="evidence.html">All 71 transactions</a> <a href="protect.html">Give a bot a guarded key</a></p>
</section>

<section class="ci"><div><p class="for">For developers</p><h2>Stop the change in a pull request</h2><p>The same answer in a terminal or a GitHub job. It fails when these checks find a problem or cannot judge everything. <a href="${REPO}/blob/main/docs/CHECK.md">What it covers</a></p></div>
<pre tabindex="0"><code>- uses: neweraXX/policyci@main
  with:
    transaction: change.xdr
    key: G…bot</code></pre></section>`;
  return page({
    file: 'index.html', title: 'policyci: know what your bot’s key can do, before you sign', body,
    description: 'Paste an OpenZeppelin smart account on Stellar testnet, or a permission change nobody has signed yet, and see what each key can do. One unguarded permission let a bot take 1 XLM past its guard.',
    scripts: ['<script src="sdk.js" defer></script>', `<script type="application/json" id="demo">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`, '<script type="module" src="app/home.js"></script>'],
  });
}
