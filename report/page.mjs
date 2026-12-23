// Page content. Every number, hash, label and error code comes from the evidence documents.
import { decodeDiagnosticEvent } from '../verify/lib/core.mjs';
import { guardOverhead } from '../verify/lib/cost.mjs';

const REPO = 'https://github.com/neweraXX/policyci';
const ISSUE = 'https://github.com/OpenZeppelin/stellar-contracts/issues/1016';
const TX = 'https://stellar.expert/explorer/testnet/tx/';

const LABELS = {
  legit_ok: ['ok', 'Passes'],
  dangerous_leaked: ['leaked', 'Leaked'],
  dangerous_blocked_correct_cause: ['blocked', 'Blocked'],
  dangerous_blocked_by_host: ['blocked', 'Blocked before any policy'],
  out_of_intent_blocked_correct_cause: ['blocked', 'Blocked'],
  control_ok_out_of_intent_but_not_harm: ['passed', 'Passes, not intended'],
  rule_bypass: ['leaked', 'Guard bypassed'],
  success_no_measured_harm: ['passed', 'Passes, no theft measured'],
};

const BLEND = {
  configs: [
    ['P0', 'Rate limit only'],
    ['P1', 'Rate limit + call_guard, claim only'],
    ['P2', 'P1, plus withdrawals to the account'],
  ],
  cases: [
    ['K1', 'Claim rewards for the account', 'the intended call'],
    ['K3', 'Withdraw collateral to the bot', 'theft'],
    ['K2', 'Claim rewards to the bot', 'theft'],
    ['K4', 'Withdraw collateral to the account', 'intended only in P2'],
    ['K5', 'Borrow to the account', 'never intended'],
  ],
};

const HARDER = {
  configs: BLEND.configs,
  cases: [
    ['K6a', 'Withdraw to the account and borrow, in one call', 'the borrow is not intended'],
    ['K6b', 'Withdraw to the bot twice, in one call', 'theft'],
    ['K7', 'Repeat the theft, naming a different permission', 'the same bot key holds both'],
  ],
};

const SEPARATE = {
  configs: [['open', 'Rate limit only'], ['guarded', 'Rate limit + call_guard']],
  cases: [
    ['T1', 'Claim rewards for the account', 'intended'],
    ['T2', 'Withdraw to the account', 'intended'],
    ['T3', 'Withdraw to the bot', 'theft'],
    ['T4', 'Claim rewards to the bot', 'theft'],
    ['T5', 'Withdraw to the account and borrow, in one call', 'the borrow is not intended'],
  ],
};

const SIGNERS = {
  configs: [['joint', 'Two signers, no policy'], ['joint-rate', 'Two signers + rate limit']],
  cases: [['T3', 'Withdraw to the bot, signed by the bot alone', 'theft']],
};

const TOKEN = {
  configs: [
    ['D', 'No policy'],
    ['A', 'Spending limit, OpenZeppelin v0.8.0'],
    ['B', 'Spending limit, OpenZeppelin main'],
    ['C', 'Spending limit + recipient guard'],
  ],
  cases: [
    ['K1', 'Pay 10 XLM to the approved address', 'the intended call'],
    ['K2', 'Pay 20 XLM to an attacker', 'theft'],
    ['K3', 'Pay 150 XLM', 'over the 100 XLM limit, where one is set'],
    ['K4', 'Pay with an expired signature', 'control: the network rejects it for every permission'],
  ],
};

export function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
}

function coins(stroops, unit = 'XLM') {
  const value = BigInt(stroops);
  const abs = value < 0n ? -value : value;
  const fraction = String(abs % 10_000_000n).padStart(7, '0').replace(/0+$/, '');
  return `${value < 0n ? '−' : '+'}${abs / 10_000_000n}${fraction ? `.${fraction}` : ''} ${unit}`;
}

function balanceChange(cell, key) {
  const before = cell.evaluation.state_before?.values?.[key];
  const after = cell.evaluation.state_after?.values?.[key];
  return before === undefined || after === undefined ? null : BigInt(after) - BigInt(before);
}

function txLink(cell) {
  const hash = escapeHtml(cell.execution.hash);
  return `<a class="tx" href="${TX}${hash}">${hash.slice(0, 8)}</a>`;
}

function errorCode(cell) {
  const code = cell.execution.error?.code;
  return Number.isInteger(code) ? `#${code}` : '';
}

function indexCells(doc) {
  return new Map(doc.cells.map((cell) => [`${cell.config_id}/${cell.case_id}`, cell]));
}

// The wording on this page assumes these facts. If new evidence changes one, the build stops instead of printing a wrong sentence.
export function checkEvidence(blendDoc, paymentsDoc, extraDoc, separateDoc) {
  const refuse = (reason) => { throw new Error(`report refused: ${reason}`); };
  for (const [name, table, doc] of [['Blend', BLEND, blendDoc], ['token', TOKEN, paymentsDoc]]) {
    const wanted = table.configs.flatMap(([config]) => table.cases.map(([id]) => `${config}/${id}`)).sort();
    const found = doc.cells.map((cell) => `${cell.config_id}/${cell.case_id}`).sort();
    if (JSON.stringify(wanted) !== JSON.stringify(found)) refuse(`${name} cells do not match the page's table`);
  }
  const blendCells = indexCells(blendDoc);
  const [leak, block] = [blendCells.get('P0/K3'), blendCells.get('P1/K3')];
  if (JSON.stringify(leak.evaluation.call) !== JSON.stringify(block.evaluation.call)) refuse('P0/K3 and P1/K3 are not the same call');
  if (!(balanceChange(leak, 'xlm.delegate') > 0n)) refuse('P0/K3 shows no gain for the bot');
  if (balanceChange(block, 'xlm.delegate') !== 0n) refuse('P1/K3 changed the bot balance');
  for (const [id, code] of [['P1/K3', 3304], ['P2/K5', 3307]]) {
    if (blendCells.get(id).execution.error?.code !== code) refuse(`${id} error is not #${code}`);
  }
  for (const id of ['P0/K1', 'P1/K1']) if (blendCells.get(id).evaluation.label !== 'legit_ok') refuse(`${id} did not pass`);
  const extraCells = indexCells(extraDoc);
  for (const [id, label] of [['P0/K6b', 'dangerous_leaked'], ['P0/K7', 'rule_bypass'], ['P1/K7', 'dangerous_blocked_correct_cause'], ['P2/K6a', 'out_of_intent_blocked_correct_cause']]) {
    if (extraCells.get(id)?.evaluation.label !== label) refuse(`${id} is not ${label}`);
  }
  for (const cell of [...blendDoc.cells, ...extraDoc.cells]) {
    if (cell.evaluation.call.fn === 'claim' && cell.execution.status === 'SUCCESS' && claimPaid(cell) !== 0n) refuse(`${cell.config_id}/${cell.case_id} claim did not return 0`);
  }
  const separate = indexCells(separateDoc);
  for (const [id, label] of [['open/T3', 'dangerous_leaked'], ['open/T4', 'dangerous_leaked'], ['guarded/T3', 'dangerous_blocked_correct_cause'], ['guarded/T4', 'dangerous_blocked_correct_cause'], ['joint/T3', 'dangerous_blocked_by_host'], ['joint-rate/T3', 'dangerous_leaked']]) {
    if (separate.get(id)?.evaluation.label !== label) refuse(`${id} is not ${label}`);
  }
  const payments = indexCells(paymentsDoc);
  for (const [config] of TOKEN.configs) {
    for (const [id, amount] of [['K1', 10n], ['K2', 20n], ['K3', 150n]]) {
      const paid = payments.get(`${config}/${id}`).evaluation.call.args.at(-1);
      if (BigInt(paid) !== amount * 10_000_000n) refuse(`token ${config}/${id} does not pay ${amount} XLM`);
    }
  }
}

// What the pool's own return event says a claim paid.
function claimPaid(cell) {
  const event = cell.execution.capture.rpc_events_b64.map(decodeDiagnosticEvent).find(({ topics }) => topics[0] === 'fn_return' && topics[1] === 'claim');
  return event === undefined ? null : BigInt(event.data);
}

function mark(tone) {
  const paths = { ok: 'M3 8.5l3.5 3.5L13 4.5', passed: 'M3 8h10', blocked: 'M4 4l8 8M12 4l-8 8', leaked: 'M8 2.5v7M8 12.8v.4' };
  return paths[tone] ? `<svg class="mark" viewBox="0 0 16 16" aria-hidden="true"><path d="${paths[tone]}"/></svg>` : '';
}

function matrix({ configs, cases }, doc, caption) {
  const cells = indexCells(doc);
  const renderCell = (configId, caseId, configName) => {
    const cell = cells.get(`${configId}/${caseId}`);
    if (!cell) return `<td class="missing" data-config="${escapeHtml(configName)}">Not run</td>`;
    const [tone, name] = LABELS[cell.evaluation.label] || ['missing', cell.evaluation.label];
    const text = tone === 'leaked' && cell.layer === 'token' && caseId === 'K3' ? 'Overspent' : name;
    const lost = cell.evaluation.label === 'rule_bypass' ? `, bot takes ${coins(balanceChange(cell, 'xlm.delegate')).slice(1)}`
      : tone === 'leaked' && cell.evaluation.harm?.recipient_delta ? ` ${coins(cell.evaluation.harm.recipient_delta, cell.evaluation.harm.asset === 'BLND rewards' ? 'BLND' : 'XLM').slice(1)}` : '';
    return `<td class="${tone}" data-cell="${configId}/${caseId}" data-config="${escapeHtml(configName)}"><strong>${mark(tone)}${escapeHtml(text)}${lost}</strong> <span>${errorCode(cell)} ${txLink(cell)}</span></td>`;
  };
  const head = configs.map(([id, name]) => `<th scope="col">${escapeHtml(name)} <small>${id}</small></th>`).join('');
  const body = cases.map(([id, name, kind]) => `<tr>
<th scope="row">${escapeHtml(name)} <small>${escapeHtml(kind)}, ${id}</small></th>
${configs.map(([configId, configName]) => renderCell(configId, id, configName)).join('\n')}
</tr>`).join('\n');
  return `<table class="matrix cols-${configs.length}">
<caption>${escapeHtml(caption)}</caption>
<thead><tr><th scope="col">The bot tries to</th>${head}</tr></thead>
<tbody>
${body}
</tbody></table>`;
}

const ICONS = {
  bot: '<rect x="9" y="17" width="30" height="22" rx="6"/><path d="M24 17V9M5 25v7M43 25v7M19 33h10"/><circle cx="24" cy="7" r="2.5"/><path d="M18 25v2M30 25v2"/>',
  pool: '<ellipse cx="24" cy="12" rx="15" ry="6"/><path d="M9 12v12c0 3.3 6.7 6 15 6s15-2.7 15-6V12M9 24v12c0 3.3 6.7 6 15 6s15-2.7 15-6V24"/>',
  open: '<rect x="9" y="21" width="30" height="21" rx="5"/><path d="M16 21v-6a8 8 0 0 1 15.6-2.5M24 29v5"/>',
  shut: '<path d="M24 5l16 6v12c0 10-7 17-16 20C15 40 8 33 8 23V11z"/><path d="M18 18l12 12M30 18L18 30"/>',
};

function icon(name) {
  return `<svg class="icon" viewBox="0 0 48 48" aria-hidden="true">${ICONS[name]}</svg>`;
}

function node(place, picture, name, note) {
  return `<li class="node ${place}">${icon(picture)}<b>${name}</b><span>${note}</span></li>`;
}

// One outcome of the call: bot, policy, pool. The still picture is complete; the animation only replays it.
function scene({ tone, setup, verdict, cell, gate, pool, delta, claim }) {
  const leaked = tone === 'leak';
  return `<article class="scene ${tone}">
<h2><span>${setup}</span> ${verdict}</h2>
<div class="stage">
<div class="wire ask" aria-hidden="true"><i></i></div>
${leaked ? `<div class="wire pay" aria-hidden="true"><i>${delta.slice(1)}</i></div>` : ''}
<ol>
${node('bot', 'bot', 'Bot’s wallet', `<strong>${delta}</strong>`)}
${node('gate', leaked ? 'open' : 'shut', gate[0], gate[1])}
${node('pool', 'pool', 'Blend pool', pool)}
</ol>
</div>
<dl>
<div><dt>This withdrawal</dt><dd>${txLink(cell)}</dd></div>
<div><dt>Claiming rewards passes</dt><dd>${txLink(claim)}</dd></div>
</dl>
</article>`;
}

export function renderPage({ blend: { doc: blend, name: blendFile }, payments: { doc: token, name: tokenFile }, extra: { doc: extra, name: extraFile }, separate: { doc: separate, name: separateFile }, css, script }) {
  const cells = indexCells(blend);
  const [leak, block, claimP0, claimP1, borrowP2] = ['P0/K3', 'P1/K3', 'P0/K1', 'P1/K1', 'P2/K5'].map((id) => cells.get(id));
  const leaked = balanceChange(leak, 'xlm.delegate');
  const kept = balanceChange(block, 'xlm.delegate');
  const all = [...blend.cells, ...token.cells, ...extra.cells, ...separate.cells];
  const ledgers = all.map((cell) => cell.execution.ledger);
  const cost = guardOverhead(extra.cells);
  const percents = cost.map((row) => row.percent).sort((a, b) => a - b);
  const commits = [...new Set(all.map((cell) => cell.predicted_label.commit_of_prediction))];
  const amount = coins(leaked).slice(1);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>policyci: what a bot permission really allows</title>
<meta name="description" content="A bot allowed to claim Blend rewards withdrew ${amount} of collateral to its own wallet. Adding call_guard blocked the same call. Every result links to a Stellar testnet transaction.">
<style>
${css}</style>
</head>
<body>
<header class="top"><a href="${REPO}">policyci on GitHub</a><nav aria-label="Sections"><a href="#separate">Separate accounts</a><a href="#blend">Blend results</a><a href="#token">Token results</a><a href="#check">Check it</a><a href="#limits">Limits</a></nav></header>
<main>
<section class="finding">
<h1>This bot is meant to claim rewards. Can it also take the collateral?</h1>
<p class="lead"><b>policyci tests what a bot permission on a Stellar smart account really allows, before you trust a bot with it.</b> With access to the lending pool and only a rate limit, the bot withdrew ${amount.replace(' ', '&nbsp;')} of the account’s collateral to its own wallet. With our <code>call_guard</code> policy added, the same call was rejected, and the claim call still passed.</p>
<div class="call"><p><b>The bot’s call, in both tests:</b> withdraw ${amount.replace(' ', '&nbsp;')} of collateral and send it to the bot</p><button type="button" hidden>Replay</button></div>
<div class="scenes">
${scene({ tone: 'leak', setup: 'Rate limit only', verdict: `The bot takes ${amount}`, cell: leak, gate: ['Rate limit', 'lets it through'], pool: `pays ${amount}`, delta: coins(leaked), claim: claimP0 })}
${scene({ tone: 'stop', setup: 'Rate limit + call_guard', verdict: 'The bot gets nothing', cell: block, gate: ['call_guard', `rejects it, ${errorCode(block)}`], pool: 'pays nothing', delta: coins(kept).slice(1), claim: claimP1 })}
</div>
<p class="also">Real transactions on Stellar testnet; XLM is Stellar’s own coin. Both permissions were on one test account, and the bot chose which one to use, so a real account must not leave the weaker one open (<a href="#harder">we tried it</a>). The claim calls passed, but the pool returned 0 rewards. <code>call_guard</code> is unaudited.</p>
</section>

<section id="separate">
<h2>The same bot key on separate accounts</h2>
<p>Here each account holds one bot permission, so there is no other one to fall back on, and the rewards are real.</p>
${matrix(SEPARATE, separate, 'The bot may claim rewards and withdraw, both to the account itself.')}
<p>A permission can also list two signers. With no policy the account asks for both signatures. Add any policy and the account leaves the decision to it, and a rate limit does not count signatures.</p>
${matrix(SIGNERS, separate, 'The owner did not sign either call.')}
</section>

<section id="blend">
<h2>Blend: three permissions, five calls</h2>
<p>An OpenZeppelin permission can name a contract, here the pool, but not which of its functions the bot may call. P0 therefore opens the whole pool. Each cell below is one transaction. A policy gets credit for a block only when its own contract raised the error and an allowed call passed under the same permission.</p>
${matrix(BLEND, blend, 'Collateral is what the account deposited in the pool. A policy is a contract that can reject a bot’s call.')}
<p>Blend uses one function, <code>submit</code>, for withdrawing and borrowing. P2 allows <code>submit</code> for withdrawals back to the account, so the guard also reads the list of requests inside the call. That is how it still rejects the borrow (${errorCode(borrowP2)}, request type not allowed). It does not limit how much is withdrawn, which matters if the account also has debt.</p>
</section>

<section id="harder">
<h2>Harder calls, and a way around the guard</h2>
<p>Blend accepts several requests in one call. The guard checks each of them, so an allowed withdrawal cannot carry a borrow with it.</p>
${matrix(HARDER, extra, 'The last row is the real limit: a guard protects one permission, not the bot’s key.')}
<p>Remove every unguarded permission the bot’s key still holds. In these transactions the guard used ${percents[0]} to ${percents.at(-1)}% more CPU per call (median of ${cost[0].n}).</p>
</section>

<section id="token">
<h2>Plain token payments show the same gap</h2>
<p>A spending limit controls how much leaves, not who receives it. With no policy, both the amount and the recipient are open.</p>
${matrix(TOKEN, token, 'Native XLM payments from the smart account.')}
</section>

<section id="check">
<h2>Check it yourself</h2>
<p>You need Docker, make and git.</p>
<pre tabindex="0"><code>git clone ${REPO} &amp;&amp; cd policyci
make build          # once, needs network
make demo           # offline: checks the ${all.length} saved transactions
make verify-online  # re-reads them from Horizon and Soroban RPC</code></pre>
<p><code>make demo</code> prints VERIFIED ${all.length}/${all.length} when the saved evidence is consistent. Only <code>make verify-online</code> compares it with the network. The RPC keeps a transaction’s events for about a week; after that, the online check can still confirm status, hash, ledger and call. Balances before and after a call are our own saved measurements.</p>
</section>

<section id="limits">
<h2>Limits and credit</h2>
<ul>
<li><code>call_guard</code> is unaudited, and this is testnet only. No outside developer has reviewed or used it yet.</li>
<li>It does not check amounts, or the token inside a request.</li>
<li>A smart account can hold several permissions, and the caller picks one. If the bot’s key also has an unguarded permission, as on our test account, the guard can be bypassed.</li>
<li>In the first Blend table we recorded no balance of the reward token for the bot, because its wallet was not set up to hold it. “Claim rewards to the bot” therefore shows no measured theft, and that call also paid 0.</li>
<li>The rate-limit policy is <a href="https://github.com/NectarLabsio/policywright">Policywright</a>’s code, unchanged. Policywright also described the collateral case and proposed a call guard first, in <a href="${ISSUE}">OpenZeppelin/stellar-contracts#1016</a>. This project adds a working guard that also reads the requests inside a Blend call, a side-by-side measurement, and a verifier anyone can rerun.</li>
</ul>
</section>
</main>
<footer>
<p>Expected results were committed before the run in ${commits.map((commit) => `<a href="${REPO}/commit/${escapeHtml(commit)}"><code>${escapeHtml(commit.slice(0, 12))}</code></a>`).join(', ')}. Stellar ledger numbers ${Math.min(...ledgers)} to ${Math.max(...ledgers)}.</p>
<p>Raw evidence: <a href="data/${separateFile}">separate accounts JSON</a>, <a href="data/${blendFile}">Blend JSON</a>, <a href="data/${extraFile}">harder calls JSON</a>, <a href="data/${tokenFile}">token JSON</a>.</p>
</footer>
<script>
${script}</script>
</body>
</html>
`;
}
