// Builds elements from plain text. Names and addresses come from strangers, so nothing here parses HTML.
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

export const txLink = (hash) => el('a', { class: 'tx', href: `https://stellar.expert/explorer/testnet/tx/${hash}` }, hash.slice(0, 8));

/** What went wrong, for a reader. The browser only says "Failed to fetch" when it cannot reach the network. */
export const reason = (error) => (error instanceof TypeError ? 'the test network could not be reached' : error.message);

/** Runs one task at a time: the button is off meanwhile, and a newer run makes an older answer void. */
export function runner(button, busyText) {
  const idle = button.textContent;
  let latest = 0;
  return async (task) => {
    latest += 1;
    const mine = latest;
    button.disabled = true;
    button.textContent = busyText;
    try { await task(() => mine === latest); } finally {
      if (mine === latest) { button.disabled = false; button.textContent = idle; }
    }
  };
}
