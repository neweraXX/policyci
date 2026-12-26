// Builds elements from plain text. Names and addresses come from strangers, so nothing here parses HTML.
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

export const txLink = (hash) => el('a', { class: 'tx', href: `https://stellar.expert/explorer/testnet/tx/${hash}` }, hash.slice(0, 8));

/**
 * What went wrong, for a reader. Each browser has its own words for "no answer", and the SDK rewraps them.
 * A rate-limited RPC throws the axios error it got (`.response.status`); the axios message itself names the
 * status code too, so a non-axios error that happens to say the same thing is read the same way.
 */
export const reason = ({ message, response }) => {
  if (response?.status === 429 || /status code 429|too many requests/i.test(message)) return 'the test network is busy right now';
  if (/failed to fetch|load failed|networkerror|network error/i.test(message)) return 'the test network could not be reached';
  return message;
};

/**
 * Runs one task at a time, and a newer run or `cancel` makes an older answer void. While it runs, the button says so
 * with `aria-disabled` and keeps the keyboard focus, which `disabled` would drop. So callers must ask `busy` themselves.
 */
export function runner(button, busyText) {
  const idle = button.textContent;
  let latest = 0;
  const rest = () => {
    button.removeAttribute('aria-disabled');
    button.textContent = idle;
    button.style.minWidth = '';
  };
  const run = async (task) => {
    latest += 1;
    const mine = latest;
    if (!run.busy()) button.style.minWidth = `${button.offsetWidth}px`;
    button.setAttribute('aria-disabled', 'true');
    button.textContent = busyText;
    try { await task(() => mine === latest); } finally { if (mine === latest) rest(); }
  };
  run.busy = () => button.getAttribute('aria-disabled') === 'true';
  run.cancel = () => { latest += 1; rest(); };
  return run;
}

/** The page's data, and the public key of our demo bot as the permissions list it. */
export const demo = JSON.parse(document.getElementById('demo').textContent);
export const demoKey = Array.from(window.StellarSdk.StrKey.decodeEd25519PublicKey(demo.bot), (byte) => byte.toString(16).padStart(2, '0')).join('');
