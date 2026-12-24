// The first page: one bot, two accounts, five calls. Recorded results first, the same calls live, then a check of any account.
import * as sdk from '@stellar/stellar-sdk';
import { guardedPermission } from '../live/guard-rule.mjs';
import { GATE_SAYS, GROUPS, moneySays, outcome } from './app/outcomes.js';
import { escapeHtml, indexCells, page, REPO, txLink } from './shell.mjs';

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
function exampleChanges({ accounts, bot, verifier, policies }, pool) {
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

// The still picture is complete without scripts: the first call and its recorded result.
function scene({ name, title, note, gate, icon: picture }, data) {
  const { state, title: verdict, detail, chip } = outcome('T3', data.recorded[name].T3);
  return `<article class="scene" id="${name}" data-state="${state}" aria-live="polite">
<h2>${title}</h2>
<p class="does">${note}</p>
<div class="stage" aria-hidden="true"><i class="wire"></i><i class="wire back"></i><i class="rest"></i><i class="coin">${chip}</i><ol>
${node('bot', 'bot', 'Bot', 'makes the call')}
${node('gate', picture, gate, GATE_SAYS[state])}
${node('vault', 'vault', 'Account’s money', moneySays(state))}
</ol></div>
<p class="verdict">${verdict}</p>
<p class="detail">${escapeHtml(detail)}</p>
<p class="source"><b>Recorded</b> <span>testnet transaction <a class="tx" href="https://stellar.expert/explorer/testnet/tx/${data.recorded[name].T3.hash}">${data.recorded[name].T3.hash.slice(0, 8)}</a></span></p>
</article>`;
}

function signers(cell, title, text, bad) {
  return `<div class="${bad ? 'pair bad' : 'pair'}"><h3>${title}</h3>
<p class="signs"><span class="no">Owner did not sign</span><span class="yes">Bot signed</span></p>
<p class="result">${text}</p>
<p class="source"><b>Recorded</b> ${txLink(cell)}</p></div>`;
}

export function homePage({ separate, plan, demo }) {
  const cells = indexCells(separate);
  const data = demoData(cells, plan, demo);
  const body = `<div class="intro split"><h1>Your bot may claim rewards. <br>Can it also take your money?</h1>
<p>policyci shows what a bot’s key can really do. On Stellar’s test network, a rate limit alone let a bot take money. Adding <code>call_guard</code> stopped the same call.</p></div>

<section class="duel" aria-label="The same call on two accounts">
<form id="try"><fieldset><legend class="unseen">What the bot tries</legend>
${GROUPS.map(({ title, cases }) => `<div class="group"><p>${title}</p><div class="row">${cases.map(([id, name]) => `<label><input type="radio" name="call" value="${id}"${id === 'T3' ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></div>`).join('\n')}
</fieldset><button class="go">Simulate on testnet</button></form>
<div class="scenes">
${ACCOUNTS.map((account) => scene(account, data)).join('\n')}
</div>
<noscript><p class="noscript">Choosing another call and simulating it need JavaScript. The results shown are recorded transactions.</p></noscript>
</section>

<section class="ask" id="check">
<div class="ask-left"><h2>What can your own bot do?</h2>
<p>Paste the address of a smart account built with OpenZeppelin, on Stellar’s test network. We read its permissions and say what each key may do, and what we cannot judge. No wallet, nothing to sign.</p>
<form id="ask"><label for="account">Account address</label><div class="field"><input id="account" name="account" placeholder="C…" spellcheck="false" autocomplete="off"><button class="go">Check</button></div></form>
<p class="try">Or look at one of ours</p>
<div class="samples">${SAMPLES.map(([name, title]) => `<button type="button" data-account="${demo.accounts[name].account}" aria-pressed="false">${title}</button>`).join('')}</div></div>
<div class="report" id="report" aria-live="polite"><p>The answer appears here: every key on the account, what it may call, and what looks wrong.</p></div>
</section>

<section class="ask" id="preview">
<div class="ask-left"><h2>What changes if you sign?</h2>
<p>Paste a transaction that adds or removes a permission, before anyone signs it. We run it against the account as it is now and say what each key could do afterwards. It is never sent.</p>
<form id="before"><label for="transaction">Unsigned transaction</label><textarea id="transaction" name="transaction" rows="3" placeholder="AAAA… (base64 XDR)" spellcheck="false" autocomplete="off"></textarea><button class="go">Preview the change</button></form>
<p class="try">Or try a change to our guarded account</p>
<div class="samples"><button type="button" data-example="open" aria-pressed="false">Add an open permission</button><button type="button" data-example="guarded" aria-pressed="false">Add a guarded one</button></div></div>
<div class="report" id="after" aria-live="polite"><p>A guard protects one permission, not the key. Adding a second permission can undo it without touching the first. The answer appears here.</p></div>
</section>

<section class="common"><p class="share">499 <span>of 3,168</span></p>
<div><h2>Open permissions are not rare</h2>
<p>In the week to 23 December 2026, 3,168 testnet accounts, not counting ours, were given a permission on another contract. 499 of them let a single key call that whole contract, with no policy at all. Many are test accounts, and some may intend it. <a href="${REPO}#how-common-is-an-open-permission">How we counted</a></p></div>
</section>

<section class="trap"><div><h2>Two signers can turn into one</h2>
<p>A permission that lists the owner and the bot needs both signatures, until you add a rate limit. Then only the rate limit decides, and it does not check who signed. OpenZeppelin <a href="https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/README.md">documents this</a>; the check above finds it.</p></div>
${signers(cells.get('joint/T3'), 'Two signers, no policy', 'Refused', false)}
${signers(cells.get('joint-rate/T3'), 'Two signers and a rate limit', 'The bot took 1 XLM', true)}
</section>

<section class="ci"><div><p class="for">For developers</p><h2>Fail the build when these checks find a problem</h2><p>The same check for a terminal or a CI job. It reads the account as it is on the ledger. <a href="${REPO}/blob/main/docs/CHECK.md">What it covers, and what it cannot judge</a></p></div>
<pre tabindex="0"><code>make build
make check ACCOUNT=C… KEY=…</code></pre></section>`;
  return page({
    file: 'index.html', title: 'policyci: what can your bot key really do?', body,
    description: 'A bot key that was only rate-limited took 1 XLM from a Stellar smart account. With call_guard the same call was blocked. Run it yourself, or check your own testnet account.',
    scripts: ['<script src="sdk.js" defer></script>', `<script type="application/json" id="demo">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`, '<script type="module" src="app/home.js"></script>'],
  });
}
