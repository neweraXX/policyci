// What every page shares: escaping, links to the evidence, and the frame.
export const REPO = 'https://github.com/neweraXX/policyci';
export const ISSUE = 'https://github.com/OpenZeppelin/stellar-contracts/issues/1016';
const TX = 'https://stellar.expert/explorer/testnet/tx/';
const PAGES = [['index.html', 'Home'], ['evidence.html', 'Evidence'], ['protect.html', 'Protect']];
// Scripts and styles only from this site; the only other address is the testnet RPC.
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src https://soroban-testnet.stellar.org; base-uri 'none'; form-action 'none'";

export function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);
}

export function txLink(cell) {
  const hash = escapeHtml(cell.execution.hash);
  return `<a class="tx" href="${TX}${hash}">${hash.slice(0, 8)}</a>`;
}

export function errorCode(cell) {
  const code = cell.execution.error?.code;
  return Number.isInteger(code) ? `#${code}` : '';
}

export function indexCells(doc) {
  return new Map(doc.cells.map((cell) => [`${cell.config_id}/${cell.case_id}`, cell]));
}

export function page({ file, title, description, body, scripts = [] }) {
  const links = PAGES.map(([href, name]) => `<a href="${href}"${href === file ? ' aria-current="page"' : ''}>${name}</a>`).join('');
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
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header><div class="wide"><a class="brand" href="index.html"><img src="icon.svg" width="26" height="26" alt="">policyci</a><nav aria-label="Pages">${links}<a href="${REPO}">GitHub</a></nav></div></header>
<main id="main" class="wide">
${body}
</main>
<footer class="wide"><p>An open-source tool for OpenZeppelin smart accounts. Stellar testnet only. <code>call_guard</code> is unaudited. A clean result means these checks found nothing, not that an account is safe.</p></footer>
</body>
</html>
`;
}
