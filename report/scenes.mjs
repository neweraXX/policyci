// The pictures of a bot at a gate, the data behind them, and the five calls on two accounts.
import * as sdk from '@stellar/stellar-sdk';
import { guardedPermission } from '../live/guard-rule.mjs';
import { GATE_SAYS, GROUPS, moneySays, outcome } from './app/outcomes.js';
import { escapeHtml, indexCells, txLink } from './shell.mjs';

const ACCOUNTS = [
  { name: 'open', title: 'Rate limit only', note: 'Limits how often the bot can act', gate: 'Rate limit', icon: 'dial' },
  { name: 'guarded', title: 'Rate limit + call_guard', note: 'Also checks what the bot does and who gets the money', gate: 'call_guard', icon: 'shield' },
];
const CASES = GROUPS.flatMap(({ cases }) => cases.map(([id]) => id));

const ICONS = {
  bot: '<rect x="9" y="17" width="30" height="22" rx="6"/><path d="M24 17V9M5 25v7M43 25v7M19 33h10"/><circle cx="24" cy="7" r="2.5"/><path d="M18 25v2M30 25v2"/>',
  dial: '<path d="M8 35a18 18 0 1 1 32 0"/><path d="M24 29l8-10"/><circle cx="24" cy="30" r="2.5"/><path d="M8 35h5M35 35h5M24 11v4"/>',
  shield: '<path d="M24 5l16 6v12c0 10-7 17-16 20C15 40 8 33 8 23V11z"/><path class="x" d="M18 18l12 12M30 18L18 30"/><path class="v" d="M16.5 24.5l5 5L32 18.5"/>',
  unlocked: '<rect x="9" y="21" width="30" height="21" rx="5"/><path d="M16 21v-6a8 8 0 0 1 15.6-2.5M24 29v5"/>',
  vault: '<rect x="6" y="8" width="36" height="30" rx="5"/><circle cx="24" cy="23" r="7.5"/><path d="M24 15.500v3M24 27.500v3M16.500 23h3M28.500 23h3M12 38v4M36 38v4"/>',
};
export const icon = (name) => `<svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[name]}</svg>`;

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
export function demoData(cells, plan, demo) {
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
export function scene({ name, title, note, gate, two = false }, { state, title: verdict, detail, chip, live = false }, source) {
  return `<article class="scene${two ? ' two' : ''}" id="${name}" data-state="${state}" data-gate="${gate[0].icon}" aria-live="polite">
<h2>${title}</h2>
<p class="does">${note}</p>
<div class="stage" aria-hidden="true">${two ? '<i class="wire old"></i>' : ''}<i class="wire"></i><i class="wire back"></i><i class="rest"></i><i class="coin">${chip}</i><ol>
${node('bot', 'bot', 'Bot', 'makes the call')}
<li class="node gate">${two ? icon('shield').replace('<svg', '<svg class="old"') : ''}${gate.map(({ icon: picture }) => icon(picture).replace('<svg', `<svg data-icon="${picture}"`)).join('')}<b>${gate[0].label}</b><span>${two ? 'the bot picks one' : GATE_SAYS[state]}</span></li>
${node('vault', 'vault', 'Account’s money', moneySays(state, live))}
</ol></div>
<p class="verdict">${verdict}</p>
<p class="detail">${escapeHtml(detail)}</p>
<p class="source">${source}</p>
</article>`;
}

function recordedScene({ name, title, note, gate, icon: picture }, data) {
  const { hash } = data.recorded[name].T3;
  return scene({ name, title, note, gate: [{ icon: picture, label: gate }] }, outcome('T3', data.recorded[name].T3), `<b>Recorded</b> <span>testnet transaction ${txLink({ execution: { hash } })}</span>`);
}

/** The element that carries the data, and the scripts of one page. */
export function scriptsFor(data, file) {
  return ['<script src="sdk.js" defer></script>', `<script type="application/json" id="demo">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`, `<script type="module" src="app/${file}"></script>`];
}

/** Five calls by one bot key on two accounts: recorded, and simulated on request. */
export function fiveCalls(data) {
  return `<section class="proof"><h2>Be the bot: five calls, two accounts</h2>
<p>We gave one bot key to two accounts and sent the same calls to both. A rate limit counts calls. <code>call_guard</code>, a policy contract in this repo, also checks what the bot calls and who gets the money.</p>
<div class="duel">
<form id="try"><fieldset><legend class="unseen">What the bot tries</legend>
${GROUPS.map(({ title, cases }) => `<div class="group"><p>${title}</p><div class="row">${cases.map(([id, name]) => `<label><input type="radio" name="call" value="${id}"${id === 'T3' ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></div>`).join('\n')}
</fieldset><button class="go">Simulate on testnet</button></form>
<div class="scenes">
${ACCOUNTS.map((account) => recordedScene(account, data)).join('\n')}
</div></div>
<noscript><p class="noscript">Choosing another call and simulating it need JavaScript. The results shown are recorded transactions.</p></noscript>
</section>`;
}
