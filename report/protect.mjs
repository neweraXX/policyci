// How to give a bot a key that stays inside its job. The code shown is the code the example runs.
import { escapeHtml, indexCells, page, REPO, txLink } from './shell.mjs';

function snippetFrom(source) {
  const [, snippet] = /\/\/ \[snippet\]\n([\s\S]*?)\/\/ \[\/snippet\]/.exec(source) ?? [];
  if (!snippet) throw new Error('live/guard-rule.mjs has no snippet');
  return snippet.trimEnd();
}

const command = (text) => `<pre tabindex="0"><code>${escapeHtml(text)}</code></pre>`;
const run = 'NET=1 scripts/noderun.sh node examples/bot-permission.mjs';

const PROBLEMS = { 'any-function': 'Can call everything in the pool', 'way-around': 'Has a way around its guard' };

/** What the check said about one key after a step. */
function answerFor({ permissions, problems, not_judged: unknown }) {
  if (unknown.length) throw new Error('the repair record has an incomplete check');
  if (!permissions.length) return '<span class="none">No permission</span>';
  return problems.length ? `<strong class="bad">${problems.map((id) => PROBLEMS[id]).join(', ')}</strong>` : '<strong class="good">No problem found</strong>';
}

/** What a withdrawal did, from its own events. A block counts only when our guard raised it. */
function effectOf({ status, paid_to: paidTo, paid, refused_by: refusedBy, error }, account, guard) {
  if (status === 'FAILED') {
    if (refusedBy !== guard) throw new Error('the repair record has a refusal that call_guard did not raise');
    return `<strong class="stopped">Blocked by call_guard, #${error}. Nobody was paid</strong>`;
  }
  if (paid !== '10000000') throw new Error('the repair record has a withdrawal that did not pay 1 XLM');
  return paidTo === account ? '1 XLM went to the account' : '<strong class="bad">1 XLM went to the bot</strong>';
}

/** The guide done once on testnet, from evidence/published/repair.json. */
function walkthrough({ account, new_key: newKey, date, steps }, guard) {
  const rows = steps.map((step) => {
    const checks = step.old_key ? `<td data-config="Old key">${answerFor(step.old_key)}</td><td data-config="New key">${answerFor(step.new_key)}</td>` : `<td colspan="2">${effectOf(step, account, guard)}</td>`;
    return `<tr><th scope="row">${escapeHtml(step.step[0].toUpperCase() + step.step.slice(1))}<small>${txLink({ execution: step })}</small></th>${checks}</tr>`;
  });
  return `<section class="log" id="log"><h2>We did this once, on a real testnet account</h2>
<p>On ${new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}, with the account build most used on testnet. Note the third row: adding the guarded key changes nothing for the old one. Only removing its permission does.</p>
<table><thead><tr><th scope="col">What happened</th><th scope="col">The check says about the old key</th><th scope="col">About the new key</th></tr></thead><tbody>
${rows.join('\n')}
</tbody></table>
<p><a href="index.html?account=${account}&amp;key=${newKey}">Check that account now</a></p></section>`;
}

export function protectPage({ guardRule, separate, extra, repair, demo }) {
  const guarded = indexCells(separate);
  const bypass = indexCells(extra).get('P0/K7');
  const body = `<div class="intro"><h1>Give the bot a narrower key</h1>
<p>Four steps, for an OpenZeppelin smart account on testnet whose bot uses the Blend lending pool. <a href="#log">We did them once on a real account</a>. <code>call_guard</code> is unaudited, so do not put real money behind it.</p></div>

<div class="guide">
<ol class="steps">
<li><h2>Make a new key for the bot</h2>
<p>Do not reuse the old one. A guard protects one permission, not the key: when the same key also held an unguarded permission, the bot named that one and took 1 XLM ${txLink(bypass)}. Any new Stellar key pair works. Give the bot the secret, and keep the public address, which starts with G, for step 2.</p></li>

<li><h2>Add one guarded permission for it</h2>
<p>The bot may claim rewards and withdraw the account’s deposit, both to the account only, ten calls an hour. Your owner key signs; it must be on permission 0. Put its secret, which starts with S, in <code>owner.key</code>. Git ignores that file.</p>
${command(`${run} add C…account G…bot owner.key`)}
<p>On our guarded account the same guard blocked a withdrawal to the bot ${txLink(guarded.get('guarded/T3'))} and let one to the account through ${txLink(guarded.get('guarded/T2'))}.</p>
<details><summary>The permission, in code</summary>
<p>The arguments for <code>add_context_rule</code>. Use this if your owner signs with a passkey or with your own tools. <a href="${REPO}/blob/main/live/guard-rule.mjs">Source</a></p>
${command(snippetFrom(guardRule))}</details></li>

<li><h2>Check what the new key can do</h2>
<p>You can also <a href="index.html#check">preview the permission before you sign it</a>. Afterwards the check should list one permission for the bot’s key and report no problem. <a href="index.html#check">You can also check it in the browser</a>.</p>
${command('make check ACCOUNT=C… KEY=G…bot')}</li>

<li><h2>Remove the old permission</h2>
<p>Point the bot at its new key first. The check lists what the old key still holds. Remove each of those by its number, then check again: it should say that the old key signs none of the permissions.</p>
${command(`make check ACCOUNT=C… KEY=G…old\n${run} remove C…account NUMBER owner.key`)}</li>
</ol>

<aside class="note"><h2>What this does not do</h2>
<p>The guard does not limit amounts, and it does not look at which asset is withdrawn. A bot with this key can still withdraw everything to the account, which matters if the account also has a loan.</p>
<p>It protects one permission. Any looser permission of the same key stays open.</p></aside>
</div>

${walkthrough(repair, demo.policies.call_guard)}`;
  return page({
    file: 'protect.html', blocked: guarded.get('guarded/T3'), title: 'policyci: protect an account', body,
    description: 'Four steps to give a bot a key on a Stellar smart account that can claim and withdraw to the account, and nothing else.',
  });
}
