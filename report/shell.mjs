// What every page shares: escaping, links to the evidence, and the frame.
import { NETWORKS } from '../live/networks.mjs';

export const REPO = 'https://github.com/neweraXX/policyci';
export const ISSUE = 'https://github.com/OpenZeppelin/stellar-contracts/issues/1016';
const TX = 'https://stellar.expert/explorer/testnet/tx/';
const PAGES = [['index.html', 'Home'], ['evidence.html', 'Evidence'], ['protect.html', 'Protect']];
// Scripts and styles only from this site; the only other addresses are the RPC servers in live/networks.mjs.
const POLICY = `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src ${Object.values(NETWORKS).join(' ')}; base-uri 'none'; form-action 'none'`;

export function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
}

/** `mark` adds a sign that the link leaves the site, where it stands alone. */
export function txLink(cell, mark) {
  const hash = escapeHtml(cell.execution.hash);
  return `<a class="tx" href="${TX}${hash}">${hash.slice(0, 8)}${mark ? glyph(mark) : ''}</a>`;
}

export function errorCode(cell) {
  const code = cell.execution.error?.code;
  return Number.isInteger(code) ? `#${code}` : '';
}

export function indexCells(doc) {
  return new Map(doc.cells.map((cell) => [`${cell.config_id}/${cell.case_id}`, cell]));
}

const PATHS = {
  arrow: 'M3 8h10M9 4l4 4-4 4', chevron: 'M4 6l4 4 4-4', out: 'M9.500 2.500h4v4M13.500 2.500L7.500 8.500M11.500 9.500v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3',
  ok: 'M4 8.500l2.700 2.700L12 5.500', stop: 'M5 5l6 6M11 5l-6 6', bad: 'M8 4v5M8 11.500v.3', eye: 'M1.500 8S4 3.500 8 3.500 14.500 8 14.500 8 12 12.500 8 12.500 1.500 8 1.500 8zM8 6.300v3.400', pen: 'M3 13l.8-3L10.500 3.300l2.200 2.200L6 12.200zM9 5l2 2',
  accounts: 'M5.500 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2 13c0-2 1.500-3.500 3.500-3.500S9 11 9 13M11 7.500a1.700 1.700 0 1 0 0-3.400M11 9.700c1.800 0 3 1.300 3 3.300', layers: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  warning: 'M8 2.500l6 11H2zM8 6.500v3.200M8 11.600v.2', coin: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 5v6M6 8h4', terminal: 'M2.500 4l3.500 3.500L2.500 11M8 12h5.500', list: 'M5.500 4h8M5.500 8h8M5.500 12h8M2.500 4h.2M2.500 8h.2M2.500 12h.2',
};
export const glyph = (name) => `<svg class="glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
export const dot = (tone, name = tone) => `<span class="dot ${tone}" aria-hidden="true">${glyph(name)}</span>`;

const SECTIONS = [
  ['separate', 'accounts', 'One key, two accounts', 'The same five calls, with and without the guard'], ['blend', 'layers', 'Three permissions on Blend', 'What each one lets through'],
  ['harder', 'warning', 'Harder calls', 'Two requests in one call, and a way around the guard'], ['token', 'coin', 'Plain token payments', 'What a spending limit does not check'],
  ['check', 'terminal', 'Check it yourself', 'Re-read every transaction from the network'], ['limits', 'list', 'Limits and credit', 'What this does not prove, and whose work it uses'],
];

/** The Evidence link, and a menu of its sections beside one recorded refusal. */
function evidenceMenu(current, blocked) {
  return `<div class="has-menu"><a href="evidence.html"${current ? ' aria-current="page"' : ''}>Evidence</a><button type="button" class="chevron" aria-expanded="false" aria-controls="sections" aria-label="Sections of the evidence" hidden>${glyph('chevron')}</button>
<div class="menu" id="sections"><div class="sheet"><ul>${SECTIONS.map(([id, picture, name, note]) => `<li><a href="evidence.html#${id}">${glyph(picture)}<b>${name}</b><span>${note}</span></a></li>`).join('')}</ul>
<div class="peek"><p class="chip">${dot('stop')}Blocked</p><p class="peek-title">The bot tried to pay itself 1&nbsp;XLM</p><p><code>call_guard</code> refused it, ${errorCode(blocked)}</p><p>${txLink(blocked, 'out')}</p><p class="small">Recorded on testnet, ledger ${blocked.execution.ledger.toLocaleString('en-US')}</p></div></div></div></div>`;
}

/** Calls travelling along lines to gates; some lines stop there. Decoration: always the same picture, and no words. */
export function lines({ rows, gates, seed }) {
  let state = seed;
  const next = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
  const WIDTH = 2240;
  const step = WIDTH / 56 / gates;
  const drawn = Array.from({ length: rows }, (_, row) => {
    const y = 28 + row * 56;
    let from = 0;
    return Array.from({ length: gates }, (__, index) => {
      const x = Math.floor((index + 0.15 + next() * 0.7) * step) * 56;
      const part = `<g data-x="${x}" data-y="${y}"><path d="M${from} ${y}H${x - 12}"${next() < 0.34 ? ' stroke-dasharray="3 7"' : ''}/><rect x="${x - 9}" y="${y - 9}" width="18" height="18" rx="5"/></g>`;
      from = x + 12;
      return part;
    }).join('') + `<path d="M${from} ${y}H${WIDTH}"/>`;
  }).join('');
  return `<div class="lines" aria-hidden="true"><svg width="${WIDTH}" height="${rows * 56}" viewBox="0 0 ${WIDTH} ${rows * 56}">${drawn}</svg></div>`;
}

export function page({ file, title, description, body, blocked, scripts = [] }) {
  const links = PAGES.map(([href, name]) => (name === 'Evidence' ? evidenceMenu(href === file, blocked) : `<a href="${href}"${href === file ? ' aria-current="page"' : ''}>${name}</a>`)).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" href="icon.svg">
<link rel="stylesheet" href="style.css">
${scripts.join('\n')}
<script type="module" src="app/shell.js"></script>
</head>
<body>
${lines({ rows: 10, gates: 6, seed: 11 })}
<a class="skip" href="#main">Skip to content</a>
<header><div class="wide"><a class="brand" href="index.html"><img src="icon.svg" width="26" height="26" alt="">policyci</a><nav aria-label="Pages">${links}<a href="${REPO}">GitHub</a><a class="cta" href="index.html#check">Check an account${glyph('arrow')}</a></nav></div></header>
<main id="main">
<div class="wide body">
${body}
</div>
</main>
<footer><div class="wide foot"><div><p class="foot-line">Read the permission before the bot does</p><a class="go" href="index.html#check">Check an account${glyph('arrow')}</a></div>
<div class="foot-links"><div><b>Pages</b><a href="index.html">Home</a><a href="evidence.html">Evidence</a><a href="protect.html">Protect</a></div>
<div><b>Evidence</b>${SECTIONS.slice(0, 5).map(([id, , name]) => `<a href="evidence.html#${id}">${name}</a>`).join('')}</div>
<div><b>Source</b><a href="${REPO}">GitHub</a><a href="${REPO}/blob/main/docs/CHECK.md">What the check covers</a><a href="${ISSUE}">The OpenZeppelin issue</a></div></div></div>
<div class="wide foot-end"><span class="wordmark" aria-hidden="true">policyci</span><p>An open-source tool for OpenZeppelin smart accounts. It reads Stellar testnet and mainnet. <code>call_guard</code> is unaudited and on testnet only. A clean result means these checks found nothing, not that an account is safe.</p></div></footer>
</body>
</html>
`;
}
