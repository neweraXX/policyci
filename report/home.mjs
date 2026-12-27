// The first page: what one signature changes, how often it happens, and a check of any account or change.
import { NETWORKS } from '../live/networks.mjs';
import { CHANGES, NOW } from './app/outcomes.js';
import { demoData, exampleChanges, icon, scene, scriptsFor } from './scenes.mjs';
import { dot, glyph, indexCells, lines, page, REPO, txLink } from './shell.mjs';

export { exampleChanges };
/** One square per address read; the flagged ones are lit. Their places in the grid mean nothing. */
function squares(all, lit) {
  const COLUMNS = 62;
  const hits = new Set();
  for (let state = 11; hits.size < lit; state = (state * 48271) % 2147483647) hits.add(state % all);
  const one = (_, index) => `<rect${hits.has(index) ? ' class="hit"' : ''} x="${(index % COLUMNS) * 18}" y="${Math.floor(index / COLUMNS) * 18}" width="14" height="14" rx="4"/>`;
  return `<svg class="squares" viewBox="0 0 ${COLUMNS * 18 - 4} ${Math.ceil(all / COLUMNS) * 18 - 4}" aria-hidden="true">${Array.from({ length: all }, one).join('')}</svg>`;
}
const SAMPLES = [['open', 'Only a rate limit'], ['guarded', 'Guarded'], ['joint', 'Two signers']];

/** The recorded story behind the picture: blocked, signed, paid. Refuses a record that does not say exactly that. */
export function readStory({ steps, bot_address: bot, date }, guard) {
  const [added, , blocked, signed, paid] = steps;
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const answered = (check, permissions, problems) => same([check.permissions ?? permissions, check.problems, check.not_judged], [permissions, problems, []]);
  const holds = added.status === 'SUCCESS' && answered(added.bot, [1], [])
    && blocked.status === 'FAILED' && blocked.refused_by === guard && blocked.error === 3306 && !blocked.paid
    && signed.status === 'SUCCESS' && answered(signed.previewed, [1, 2], ['way-around']) && answered(signed.bot, [1, 2], ['way-around'])
    && paid.status === 'SUCCESS' && paid.paid_to === bot && paid.paid === '10000000'
    && blocked.asked?.args[2] === bot && same(blocked.asked, paid.asked)
    && added.ledger < blocked.ledger && blocked.ledger < signed.ledger && signed.ledger < paid.ledger;
  if (!holds) throw new Error('evidence/published/signature.json no longer shows what the first page says');
  return { blocked, signed, paid, day: new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) };
}

/** One account before and after a signature. */
function oneSignature(record, guard) {
  const { blocked, signed, paid, day } = readStory(record, guard);
  const link = (step) => txLink({ execution: step });
  const guarded = { icon: 'shield', label: 'Guarded permission' };
  const either = ['unlocked', 'shield'].map((picture) => ({ icon: picture, label: 'Two permissions' }));
  const story = `<section class="story" id="happened"><h2>This happened on one testnet account on ${day}, in this order</h2>
<ol>
<li>${dot('stop')}<b>The bot was blocked</b><span>It tried to pay itself 1&nbsp;XLM</span>${txLink({ execution: blocked }, 'out')}</li>
<li>${dot('seen', 'eye')}<b>The preview warned</b><span>Our record, not a transaction</span></li>
<li>${dot('signed', 'pen')}<b>The owner signed</b><span>A second permission, no limits</span>${txLink({ execution: signed }, 'out')}</li>
<li>${dot('bad')}<b>The bot was paid 1&nbsp;XLM</b><span>By the same withdrawal</span>${txLink({ execution: paid }, 'out')}</li>
</ol></section>`;
  const duel = `<section class="duel" aria-label="One account, before and after a signature">
<form id="sign"><fieldset><legend class="unseen">The change</legend>
<div class="group"><p>Someone asks you to sign a new permission for the bot</p><div class="row">${Object.entries(CHANGES).map(([id, { name }]) => `<label><input type="radio" name="change" value="${id}"${id === 'open' ? ' checked' : ''}><span>${name}</span></label>`).join('')}</div></div>
</fieldset><div class="act"><button class="go">Check it live</button><small>On testnet, nothing is sent</small></div></form>
<div class="scenes">
${scene({ name: 'now', title: 'Now', note: 'The bot’s key has one permission, and it is guarded', gate: [guarded] }, NOW, `<b>Recorded</b> <span>its withdrawal to itself was blocked ${link(blocked)}</span>`)}
${scene({ name: 'signed', title: 'If you sign', note: CHANGES.open.note, gate: either, two: true }, { ...CHANGES.open.after, live: true }, `<b>Recorded</b> <span>the same withdrawal paid the bot 1 XLM ${link(paid)}</span>`)}
</div>
</section>`;
  return { duel, story };
}

export function homePage({ separate, signature, field, plan, demo }) {
  const data = demoData(indexCells(separate), plan, demo);
  const { duel, story } = oneSignature(signature, demo.policies.call_guard);
  const flagged = field.problems['any-function'];
  const body = `<div class="hero"><div class="hero-text"><h1>Know what your bot’s key can do. Before you sign.</h1>
<p class="lead">For anyone who lets a bot act on a Stellar smart account. policyci reads a permission change nobody has signed yet and says whether the bot could take the money.</p>
<div class="buttons"><a class="go" href="#check">Check an account${glyph('arrow')}</a><a class="ghost" href="evidence.html">Be the bot${glyph('arrow')}</a></div>
<p class="small">For OpenZeppelin accounts, on testnet and mainnet. No wallet needed.</p></div>
${duel}</div>
${story}

<section class="ask" id="check">
<div class="ask-left"><h2>Try it on your own</h2>
<p>Paste a smart account, on testnet or mainnet, to see what its keys may do. Or paste an unsigned transaction that adds or removes a permission, to see what would change. No wallet, no signature from you, and nothing is sent.</p>
<form id="ask"><label for="subject">Account address, or transaction (base64 XDR)</label><textarea id="subject" name="subject" rows="3" placeholder="C… or AAAA…" spellcheck="false" autocomplete="off" aria-describedby="subject-error"></textarea><p class="field-error" id="subject-error" hidden></p><div class="nets" id="nets"><p>No need to choose a network. We look on both.</p><ul>${Object.keys(NETWORKS).map((name) => `<li data-net="${name}" data-state="idle"><i></i>${name[0].toUpperCase()}${name.slice(1)}<small></small></li>`).join('')}</ul></div><button class="go">Check</button></form>
<p class="try">Or look at one of ours</p>
<div class="samples">${SAMPLES.map(([name, title]) => `<button type="button" data-account="${demo.accounts[name].account}" aria-pressed="false">${title}</button>`).join('')}<button type="button" data-example="open" aria-pressed="false">An unsigned change</button></div></div>
<div class="report" id="report" aria-live="polite"><p>The answer appears here: every key on the account, what it may call, and what looks wrong.</p></div>
</section>

<section class="before-after" aria-labelledby="before-after-title">
<h2 id="before-after-title">Before you rely on a bot’s key</h2>
<ul class="comparisons">
<li class="comparison"><span class="was"><span class="mark" aria-hidden="true">✕</span><span>A rate limit alone still lets the bot pay itself</span></span><span class="arrow" aria-hidden="true">→</span><span class="now"><span class="mark" aria-hidden="true">✓</span><span>Add <code>call_guard</code>, and the same key is blocked, <code>#3306</code></span></span><small><a href="https://stellar.expert/explorer/testnet/tx/085c000cc0ad2f4d5890430ba8ec5855276fd463db31b98197895ff611af5002">085c000c</a> → <a href="https://stellar.expert/explorer/testnet/tx/f6412c06435576adc69399d24d0334c1c278ba92ca8790d6db5b8b7b789ea786">f6412c06</a></small></li>
<li class="comparison"><span class="was"><span class="mark" aria-hidden="true">✕</span><span>One permission added later opens a way around the guard above</span></span><span class="arrow" aria-hidden="true">→</span><span class="now"><span class="mark" aria-hidden="true">✓</span><span>The preview flags it before anyone signs</span></span><small><a href="#happened">The recorded sequence above</a></small></li>
<li class="comparison"><span class="was"><span class="mark" aria-hidden="true">✕</span><span>No outside account has checked this</span></span><span class="arrow" aria-hidden="true">→</span><span class="now"><span class="mark" aria-hidden="true">✓</span><span>${field.answered} testnet addresses not identified as ours, checked by the same tool; ${field.problems['any-function']} flagged (below)</span></span></li>
<li class="comparison"><span class="was"><span class="mark" aria-hidden="true">✕</span><span>Permission changes get reviewed by hand, if at all</span></span><span class="arrow" aria-hidden="true">→</span><span class="now"><span class="mark" aria-hidden="true">✓</span><span>A public GitHub job rejects the open example</span></span><small><a href="${REPO}/actions/workflows/permission-gate.yml">permission-gate.yml</a>, public</small></li>
<li class="comparison"><span class="was"><span class="mark" aria-hidden="true">✕</span><span>A permission lists two signers, so it should need both</span></span><span class="arrow" aria-hidden="true">→</span><span class="now"><span class="mark" aria-hidden="true">✓</span><span>With a policy attached, it may not</span></span><small><a href="https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/README.md">OpenZeppelin documents this</a></small></li>
</ul>
</section>

</div>
<section class="dark">${lines({ rows: 21, gates: 12, seed: 5 })}<div class="wide">
<div class="dark-head"><h2>We ran it on ${field.answered} addresses not identified as ours</h2>
<p>Testnet addresses that someone else gave a key to call another contract, over the week the network still keeps. One address per contract, so it is not us picking the easy ones.</p></div>
<div class="count"><div class="count-top"><p class="big"><b>${flagged}</b> of <b>${field.answered}</b></p>
<div><h3>answers flag a key that can call every function of its contract</h3><p>Each square is one address we read</p></div></div>
${squares(field.answered, flagged)}
<ul class="facts"><li><b>${field.accounts_tried}</b><span>addresses tried</span></li><li><b>${field.seconds_per_account.median}s</b><span>to read one (median)</span></li><li><b>499 of 3,168</b><span>such accounts had an open permission, over the whole week</span></li></ul></div>
<p class="fine-print">${field.accounts_tried - field.answered} of the ${field.accounts_tried} were not an OpenZeppelin account at all by the time we read them. ${field.complete_answer} of the ${field.answered} came back with nothing left unjudged; most of the ${flagged} flagged ones still have something these checks could not read, and the output says what. <a href="${REPO}#how-common-is-an-open-permission">How we counted</a> · <a href="${REPO}/blob/main/evidence/published/field-results.json">the numbers</a></p>
</div></section>
<div class="wide body">
<section class="next"><a href="evidence.html"><b>Be the bot${glyph('arrow')}</b><span>Try five calls on two accounts, and see all 71 recorded transactions</span></a><a href="protect.html"><b>Give a bot a narrower key${glyph('arrow')}</b><span>Four steps, and an account where we did it</span></a></section>

<section class="ci"><div><p class="for">For developers</p><h2>Stop the change in a pull request</h2><p>The same answer in a terminal or a GitHub job. It fails when these checks find a problem or cannot judge everything. <a href="${REPO}/blob/main/docs/CHECK.md">What it covers</a></p></div>
<pre tabindex="0"><code>- uses: actions/checkout@v4
- uses: neweraXX/policyci@main
  with:
    transaction: change.xdr
    key: G…bot</code></pre></section>`;
  return page({
    file: 'index.html', title: 'policyci: know what your bot’s key can do, before you sign', body,
    blocked: indexCells(separate).get('guarded/T3'),
    description: 'Paste an OpenZeppelin smart account on Stellar testnet or mainnet, or a permission change nobody has signed yet, and see what each key can do. One unguarded permission let a bot take 1 XLM past its guard.',
    scripts: scriptsFor(data, 'home.js'),
  });
}
