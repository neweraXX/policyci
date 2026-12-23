// How to give a bot a key that stays inside its job. The code shown is the code the example runs.
import { escapeHtml, indexCells, page, REPO, txLink } from './shell.mjs';

function snippetFrom(source) {
  const [, snippet] = /\/\/ \[snippet\]\n([\s\S]*?)\/\/ \[\/snippet\]/.exec(source) ?? [];
  if (!snippet) throw new Error('live/guard-rule.mjs has no snippet');
  return snippet.trimEnd();
}

const command = (text) => `<pre tabindex="0"><code>${escapeHtml(text)}</code></pre>`;
const run = 'NET=1 scripts/noderun.sh node examples/bot-permission.mjs';

export function protectPage({ guardRule, separate, extra }) {
  const guarded = indexCells(separate);
  const bypass = indexCells(extra).get('P0/K7');
  const body = `<div class="intro"><h1>Give the bot a key that stays inside its job</h1>
<p>Four steps, for an OpenZeppelin smart account on testnet whose bot uses the Blend lending pool. We ran these commands on a new account. <code>call_guard</code> is unaudited, so do not put real money behind it.</p></div>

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
<p>It should list one permission for the bot’s key and report no problem. <a href="index.html#check">You can also check it in the browser</a>.</p>
${command('make check ACCOUNT=C… KEY=G…bot')}</li>

<li><h2>Remove the old permission</h2>
<p>Point the bot at its new key first. The check lists what the old key still holds. Remove each of those by its number, then check again: it should say that the old key signs none of the permissions.</p>
${command(`make check ACCOUNT=C… KEY=G…old\n${run} remove C…account NUMBER owner.key`)}</li>
</ol>

<aside class="note"><h2>What this does not do</h2>
<p>The guard does not limit amounts, and it does not look at which asset is withdrawn. A bot with this key can still withdraw everything to the account, which matters if the account also has a loan.</p>
<p>It protects one permission. Any looser permission of the same key stays open.</p></aside>
</div>`;
  return page({
    file: 'protect.html', title: 'policyci: protect an account', body,
    description: 'Four steps to give a bot a key on a Stellar smart account that can claim and withdraw to the account, and nothing else.',
  });
}
