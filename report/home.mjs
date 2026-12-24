// The first page: what one signature changes, how often it happens, and a check of any account or change.
import { CHANGES, NOW } from './app/outcomes.js';
import { demoData, exampleChanges, icon, scene, scriptsFor } from './scenes.mjs';
import { errorCode, indexCells, page, REPO, txLink } from './shell.mjs';

export { exampleChanges };
const SAMPLES = [['open', 'Only a rate limit'], ['guarded', 'Guarded'], ['joint', 'Two signers']];

/** One account before and after a signature. The proof is one recorded pair: same call, same key, same account, two permissions. */
function oneSignature(extra) {
  const cells = indexCells(extra);
  const [blocked, paid] = ['P1/K7', 'P0/K7'].map((id) => cells.get(id));
  if (JSON.stringify(blocked.evaluation.call) !== JSON.stringify(paid.evaluation.call)) throw new Error('the recorded pair is not one call');
  const guarded = { icon: 'shield', label: 'Guarded permission' };
  const either = ['unlocked', 'shield'].map((picture) => ({ icon: picture, label: 'Two permissions' }));
  return `<section class="duel" aria-label="One account, before and after a signature">
<form id="sign"><fieldset><legend class="unseen">The change</legend>
<div class="group"><p>Someone asks you to sign a new permission for the bot</p><div class="row">${Object.entries(CHANGES).map(([id, { name }]) => `<label><input type="radio" name="change" value="${id}"${id === 'open' ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></div>
</fieldset><div class="act"><button class="go">Check it live</button><small>On testnet, nothing is sent</small></div></form>
<div class="scenes">
${scene({ name: 'now', title: 'Now', note: 'The bot’s key has one permission, and it is guarded', gate: [guarded] }, NOW, `<b>Recorded</b> <span>a withdrawal to the bot was blocked</span>`)}
${scene({ name: 'signed', title: 'If you sign', note: CHANGES.open.note, gate: either, two: true }, { ...CHANGES.open.after, live: true }, `<b>Recorded</b> <span>the same call through an open permission paid 1 XLM</span>`)}
</div>
<p class="fine-print" id="happened">This has happened. On a test account with both permissions, one withdrawal by one key was blocked through the guarded one (${txLink(blocked)}, error ${errorCode(blocked)}) and paid through the open one (${txLink(paid)}).</p>
</section>`;
}

export function homePage({ separate, extra, plan, demo }) {
  const data = demoData(indexCells(separate), plan, demo);
  const body = `<div class="intro split"><h1>Know what your bot’s key can do. <br>Before you sign.</h1>
<p>For anyone who lets a bot act on a Stellar smart account. policyci reads a permission change nobody has signed yet and says whether the bot could take the money. For OpenZeppelin accounts, on testnet.</p></div>

${oneSignature(extra)}

<section class="common"><p class="share">499 <span>of 3,168</span></p>
<div><h2>How often it happens</h2>
<p>In the week to 23 December 2026, 3,168 testnet accounts, not counting ours, were given a permission on another contract. 499 of them let a single key call that whole contract, with no policy at all. Many are test accounts, and some may intend it. <a href="${REPO}#how-common-is-an-open-permission">How we counted</a></p></div>
</section>

<section class="ask" id="check">
<div class="ask-left"><h2>Try it on your own</h2>
<p>Paste a smart account to see what its keys may do. Or paste an unsigned transaction that adds or removes a permission, to see what would change. No wallet, nothing is signed or sent.</p>
<form id="ask"><label for="subject">Account address, or transaction (base64 XDR)</label><textarea id="subject" name="subject" rows="3" placeholder="C… or AAAA…" spellcheck="false" autocomplete="off"></textarea><button class="go">Check</button></form>
<p class="try">Or look at one of ours</p>
<div class="samples">${SAMPLES.map(([name, title]) => `<button type="button" data-account="${demo.accounts[name].account}" aria-pressed="false">${title}</button>`).join('')}<button type="button" data-example="open" aria-pressed="false">An unsigned change</button></div></div>
<div class="report" id="report" aria-live="polite"><p>The answer appears here: every key on the account, what it may call, and what looks wrong.</p></div>
</section>

<section class="next"><a href="evidence.html"><b>Be the bot</b><span>Try five calls on two accounts, and see all 71 recorded transactions</span></a><a href="protect.html"><b>Give a bot a narrower key</b><span>Four steps, and an account where we did it</span></a></section>

<section class="ci"><div><p class="for">For developers</p><h2>Stop the change in a pull request</h2><p>The same answer in a terminal or a GitHub job. It fails when these checks find a problem or cannot judge everything. <a href="${REPO}/blob/main/docs/CHECK.md">What it covers</a></p></div>
<pre tabindex="0"><code>- uses: neweraXX/policyci@main
  with:
    transaction: change.xdr
    key: G…bot</code></pre></section>`;
  return page({
    file: 'index.html', title: 'policyci: know what your bot’s key can do, before you sign', body,
    description: 'Paste an OpenZeppelin smart account on Stellar testnet, or a permission change nobody has signed yet, and see what each key can do. One unguarded permission let a bot take 1 XLM past its guard.',
    scripts: scriptsFor(data, 'home.js'),
  });
}
