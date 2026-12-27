// The built site in a real browser, with its content security policy on. Run with `make test-browser`.
// Without network it checks what a visitor sees when testnet is down. With LIVE=1 it also runs the five calls on testnet.
import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openBrowser, serve } from './chrome.mjs';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../out');
const PAGES = ['index.html', 'evidence.html', 'protect.html'];
const LIVE = process.env.LIVE === '1';
let site;
let browser;
before(async () => {
  site = await serve(OUT);
  browser = await openBrowser();
});
after(async () => { await browser?.close(); site?.close(); });

const go = async (page, size) => { browser.errors.length = 0; await browser.open(`${site.url}/${page}`, size); };
const click = (selector) => browser.run(`document.querySelector(${JSON.stringify(selector)}).click()`);
const textOf = (selector) => browser.run(`document.querySelector(${JSON.stringify(selector)}).innerText`);
const states = () => browser.run(`[...document.querySelectorAll('.proof .scene')].map((scene) => scene.dataset.state)`);
const choose = (id) => click(`input[value=${id}]`);
const RECORDED = { T1: ['fine', 'fine'], T2: ['fine', 'fine'], T3: ['taken', 'blocked'], T4: ['taken', 'blocked'], T5: ['loan', 'blocked'] };

for (const page of PAGES) for (const width of [390, 768, 1440]) {
  test(`${page} at ${width}px: nothing overflows, nothing is refused by the security policy`, async () => {
    await go(page, { width, height: 844 });
    assert.ok(await browser.run('document.documentElement.scrollWidth <= innerWidth'), 'the page scrolls sideways');
    assert.equal(await browser.run(`document.fonts.ready.then(() => document.fonts.check('16px "Geist"'))`), true);
    assert.deepEqual(browser.errors.filter((text) => /Content Security Policy|Refused|SyntaxError|TypeError|404/.test(text)), []);
  });
}

test('on a phone both results are on the first screen', async () => {
  await go('index.html', { width: 390, height: 844 });
  const bottoms = await browser.run(`[...document.querySelectorAll('#now .verdict, #signed .verdict')].map((node) => node.getBoundingClientRect().bottom)`);
  assert.ok(bottoms.length === 2 && bottoms.every((bottom) => bottom <= 844), String(bottoms));
});

test('on a laptop both results are on the first screen', async () => {
  await go('index.html', { width: 1440, height: 900 });
  const bottoms = await browser.run(`[...document.querySelectorAll('#now .verdict, #signed .verdict')].map((node) => node.getBoundingClientRect().bottom)`);
  assert.ok(bottoms.length === 2 && bottoms.every((bottom) => bottom <= 900), String(bottoms));
});

test('the light weight is loaded, and only large text uses it', async () => {
  for (const page of PAGES) for (const width of [390, 1440]) {
    await go(page, { width, height: 844 });
    const light = await browser.run(`document.fonts.ready.then(() => [...document.querySelectorAll('body *')].filter((node) => [...node.childNodes].some((child) => child.nodeType === 3 && child.data.trim()) && getComputedStyle(node).fontWeight < 400).map((node) => [parseFloat(getComputedStyle(node).fontSize), node.textContent.slice(0, 40)]))`);
    assert.ok(light.length > 0, `${page}: nothing is light`);
    assert.deepEqual(light.filter(([size]) => size < 24), [], `${page} at ${width}px`);
    assert.equal(await browser.run(`document.fonts.check('300 40px "Geist"')`), true);
  }
});

test('the header button lands on the check, not under the header', async () => {
  await go('protect.html', { width: 1440, height: 900 });
  await click('nav .cta');
  await browser.until(`location.pathname.endsWith('index.html') && document.querySelector('#check h2')?.getBoundingClientRect().top < 300`);
  const [title, header] = await browser.run(`[document.querySelector('#check h2').getBoundingClientRect().top, document.querySelector('header').getBoundingClientRect().bottom]`);
  assert.ok(title >= header, `${title} is above ${header}`);
});

test('the Evidence menu opens from the keyboard, and Escape closes it and gives the focus back', async () => {
  await go('index.html');
  const shown = () => browser.run(`getComputedStyle(document.querySelector('.menu')).visibility === 'visible'`);
  assert.equal(await shown(), false);
  await browser.run(`document.querySelector('.chevron').focus()`);
  await click('.chevron');
  assert.equal(await shown(), true);
  assert.equal(await browser.run(`document.querySelector('.chevron').getAttribute('aria-expanded')`), 'true');
  await browser.run(`document.querySelector('.menu a').focus()`);
  await browser.press('Escape', 27);
  await browser.until(`getComputedStyle(document.querySelector('.menu')).visibility === 'hidden'`, 2000);
  assert.equal(await browser.run(`document.activeElement.className`), 'chevron');
});

test('the Evidence menu opens under the mouse and stays inside the window', async () => {
  for (const width of [820, 1024, 1440]) {
    await go('index.html', { width, height: 900 });
    const [x, y] = await browser.run(`(({ x, y, width, height }) => [x + width / 2, y + height / 2])(document.querySelector('.has-menu > a').getBoundingClientRect())`);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await browser.until(`document.querySelector('.has-menu').classList.contains('open')`, 3000);
    const { left, right } = await browser.run(`(({ left, right }) => ({ left, right }))(document.querySelector('.sheet').getBoundingClientRect())`);
    assert.ok(left >= 0 && right <= width, `${left} to ${right} in ${width}`);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 700 });
    await browser.until(`!document.querySelector('.has-menu').classList.contains('open')`, 3000);
  }
});

test('Copy puts the exact command on the clipboard and says so', async () => {
  await go('protect.html');
  await browser.run(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.copied = text; } } })`);
  await click('.copy');
  await browser.until(`document.querySelector('.copy').textContent === 'Copied'`, 3000);
  assert.equal(await browser.run(`window.copied === document.querySelector('.copybox pre').textContent`), true);
  assert.match(await browser.run('window.copied'), /^NET=1 scripts\/noderun\.sh/);
});

test('a gate lights up when the pointer comes near, and only that one', async () => {
  await go('index.html');
  const lit = () => browser.run(`document.querySelectorAll('.lines .on').length`);
  assert.equal(await lit(), 0);
  const [x, y] = await browser.run(`(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('.dark').scrollIntoView(); const spot = [...document.querySelectorAll('.dark .lines rect')].map((node) => node.getBoundingClientRect()).find(({ x, y }) => x > 20 && x < innerWidth - 40 && y > 90 && y < 800); return [spot.x + 9, spot.y + 9]; })()`);
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await browser.until(`document.querySelectorAll('.dark .lines .on').length === 1`, 3000);
});

test('choosing a call shows what was recorded for it', async () => {
  await go('evidence.html');
  for (const [id, expected] of Object.entries(RECORDED)) {
    await choose(id);
    assert.deepEqual(await states(), expected, id);
    assert.match(await textOf('#open .source'), /^Recorded/);
  }
});

test('the calls can be chosen with the keyboard', async () => {
  await go('evidence.html');
  await browser.run(`document.querySelector('input[value=T3]').focus()`);
  await browser.press('ArrowRight', 39);
  assert.equal(await browser.run(`document.querySelector('#try input:checked').value`), 'T4');
  assert.equal(await textOf('#open .verdict'), 'The bot took the rewards');
});

test('when testnet cannot be reached, the recorded result stays and the failure is said', async () => {
  await go('index.html');
  await browser.send('Network.setBlockedURLs', { urls: ['*soroban-testnet.stellar.org*'] });
  await click('#sign .go');
  await browser.until(`document.querySelectorAll('.scene[data-state=other]').length === 2`);
  assert.match(await textOf('#signed'), /Could not preview it[\s\S]*the network could not be reached/);
  await click('[data-account]');
  await browser.until(`/Could not check/.test(document.querySelector('#report').innerText)`);
  await browser.send('Network.setBlockedURLs', { urls: [] });
  await go('evidence.html');
  await browser.send('Network.setBlockedURLs', { urls: ['*soroban-testnet.stellar.org*'] });
  await click('#try .go');
  await browser.until(`document.querySelectorAll('.failed').length === 2`);
  assert.deepEqual(await states(), RECORDED.T3);
  assert.match(await textOf('#open .source'), /^Recorded[\s\S]*Could not simulate it: the network could not be reached/);
  assert.equal(await browser.run(`document.querySelector('#try .go').getAttribute('aria-disabled')`), null);
  await browser.send('Network.setBlockedURLs', { urls: [] });
});

// Answers every request only when the test says so, so that "while it runs" can be looked at.
const HELD_TESTNET = `(() => {
  let sdk;
  window.asked = 0;
  Object.defineProperty(window, 'StellarSdk', { configurable: true, get: () => sdk, set: (value) => {
    sdk = value;
    const held = () => { window.asked += 1; return new Promise((_, reject) => { (window.waiting ??= []).push(() => reject(new Error('Failed to fetch'))); }); };
    value.rpc.Server.prototype.getLedgerEntries = held;
    value.rpc.Server.prototype._simulateTransaction = held;
  } });
})()`;
const withHeldTestnet = async (work) => {
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: HELD_TESTNET });
  try { await work(); } finally { await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
};

for (const width of [390, 1440]) test(`at ${width}px a running check moves nothing, keeps the focus and runs once`, () => withHeldTestnet(async () => {
  await go('index.html', { width, height: 900 });
  const places = () => browser.run(`['h1', '#signed', '#happened', '#check'].map((selector) => Math.round(document.querySelector(selector).getBoundingClientRect().top + scrollY)).concat(document.querySelector('#sign .go').offsetWidth)`);
  await browser.run('document.fonts.ready.then(() => 0)');
  const before = await places();
  await browser.run(`document.querySelector('#sign .go').focus()`);
  await click('#sign .go');
  const asked = await browser.run('window.asked');
  assert.ok(asked > 0);
  assert.deepEqual(await places(), before);
  await click('#sign .go');
  assert.equal(await browser.run('window.asked'), asked, 'a second press must not ask again');
  assert.equal(await browser.run(`document.activeElement === document.querySelector('#sign .go')`), true);
  await click('#sign input[value=guarded]');
  assert.deepEqual(await places(), before, 'choosing the other change');
  await browser.until(`(() => { for (const fail of window.waiting.splice(0)) fail(); return document.querySelector('#signed').dataset.state === 'other'; })()`);
  assert.deepEqual(await places(), before, 'after the network failed');
}));

test('choosing another call while one is running gives the button back at once', () => withHeldTestnet(async () => {
  await go('evidence.html');
  await click('#try .go');
  assert.equal(await browser.run(`document.querySelector('#try .go').ariaDisabled`), 'true');
  await choose('T1');
  assert.deepEqual([await browser.run(`document.querySelector('#try .go').ariaDisabled`), await textOf('#try .go'), await states()], [null, 'Simulate on testnet', RECORDED.T1]);
}));

test('a wrong entry is explained next to the field, kept, and forgiven on the next key', () => withHeldTestnet(async () => {
  for (const [entry, reason] of [['', /Paste an account address/], ['GCV6E3YL2YLPCB7DWL6JNE7KASLGHN3PVXIE3OIXUIAWCKKZDP4WANQJ', /key, not a contract address/], ['CNONSENSE', /starts with C and has 56/], ['hello there', /not a transaction[\s\S]*starts with C/]]) {
    await go('index.html');
    await browser.run(`(() => { const form = document.querySelector('#ask'); form.elements.subject.value = ${JSON.stringify(entry)}; form.requestSubmit(); })()`);
    await browser.until(`!document.querySelector('#subject-error').hidden`, 3000);
    assert.match(await textOf('#subject-error'), reason);
    assert.deepEqual(await browser.run(`(({ value, ariaInvalid }) => [value, ariaInvalid])(document.querySelector('#subject'))`), [entry, 'true']);
    await browser.run(`document.querySelector('#subject').dispatchEvent(new Event('input', { bubbles: true }))`);
    assert.deepEqual(await browser.run(`[document.querySelector('#subject-error').hidden, document.querySelector('#subject').getAttribute('aria-invalid')]`), [true, null]);
  }
}));

test('an address that is not a contract is refused without asking the network', async () => {
  await go('index.html?account=CNONSENSE');
  await browser.until(`/not a contract address/.test(document.querySelector('#report').innerText)`);
});

// A rate-limited RPC throws the axios error it got, shaped `{ message, response: { status: 429 } }`. The two fake
// errors below isolate reason()'s two ways of recognising that: one has the status but a message that does not
// say 429 (axios itself can say just 'Network Error'), the other says 429 in the message with no `.response` at
// all (defensive: some other error shape might only have the text) -- so neither alone could pass by accident.
const fake429 = (errorJs) => `(() => {
  let sdk;
  Object.defineProperty(window, 'StellarSdk', { configurable: true, get: () => sdk, set: (value) => {
    sdk = value;
    value.rpc.Server.prototype.getLedgerEntries = async () => { throw ${errorJs}; };
    value.rpc.Server.prototype._simulateTransaction = value.rpc.Server.prototype.getLedgerEntries;
  } });
})()`;
const FAKE_429_STATUS = fake429("Object.assign(new Error('Network Error'), { response: { status: 429 } })");
const FAKE_429_MESSAGE = fake429("new Error('Request failed with status code 429')");

for (const [name, script] of [['a response.status of 429, with a message that does not say so', FAKE_429_STATUS], ['a message naming 429, with no response at all', FAKE_429_MESSAGE]]) {
  test(`a rate-limited RPC is shown as busy, not as the raw error the SDK threw (${name})`, async () => {
    const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
    await go('index.html?account=CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF');
    await browser.until(`/Could not check/.test(document.querySelector('#report').innerText)`);
    assert.match(await textOf('#report'), /Could not check[\s\S]*the network is busy right now/);
    await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  });
}

// An account whose permission name is markup, answered inside the page instead of by testnet.
const HOSTILE = '<img src=x onerror="window.hacked = true">';
const FAKE_TESTNET = `(() => {
  let sdk;
  Object.defineProperty(window, 'StellarSdk', { configurable: true, get: () => sdk, set: (value) => {
    sdk = value;
    const { xdr, nativeToScVal } = value;
    const u32 = (n) => nativeToScVal(n, { type: 'u32' });
    const symbol = (text) => xdr.ScVal.scvSymbol(text);
    const signer = xdr.ScVal.scvVec([symbol('Delegated'), nativeToScVal(value.StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(7)), { type: 'address' })]);
    const rule = xdr.ScVal.scvMap([
      ['context_type', xdr.ScVal.scvVec([symbol('Default')])], ['name', xdr.ScVal.scvString(${JSON.stringify(HOSTILE)})], ['policies', xdr.ScVal.scvVec([])],
      ['signers', xdr.ScVal.scvVec([signer])], ['valid_until', xdr.ScVal.scvVoid()],
    ].map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val })));
    const instance = xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({
      executable: xdr.ContractExecutable.contractExecutableWasm(new Uint8Array(32)), storage: [new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([symbol('NextId')]), val: u32(1) })],
    }));
    value.rpc.Server.prototype.getLedgerEntries = async (key) => ({ latestLedger: 50, entries: [{ key, val: { contractData: () => ({ val: () => instance }) } }] });
    value.rpc.Server.prototype._simulateTransaction = async (transaction) => {
      const name = transaction.operations[0].func.invokeContract().functionName().toString();
      return { latestLedger: 50, results: [{ xdr: (name === 'get_context_rules_count' ? u32(1) : rule).toXDR('base64') }] };
    };
  } });
})()`;

test('a permission name with markup in it is shown as text, and full control is reported once the key is picked', async () => {
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_TESTNET });
  await go('index.html?account=CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF');
  await browser.until(`document.querySelector('.key')`);
  assert.ok((await textOf('.key')).includes(HOSTILE));
  assert.equal(await browser.run(`document.querySelectorAll('#report img').length + Number(Boolean(window.hacked))`), 0);
  assert.match(await textOf('#report'), /Not everything could be judged[\s\S]*incomplete[\s\S]*Which key is the bot’s\?/);
  await click('.pick');
  assert.match(await textOf('#report'), /This key can do anything on this account[\s\S]*May do anything/);
  assert.match(await browser.run('location.search'), /&key=(07){32}$/);
  assert.equal(await browser.run(`document.activeElement.className`), 'pick', 'the keyboard stays where it was');
  await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
});

// Two keys on one permission, and a server that waits when it is told to.
const TWO_KEYS = FAKE_TESTNET.replace("xdr.ScVal.scvVec([signer])", "xdr.ScVal.scvVec([signer, xdr.ScVal.scvVec([symbol('Delegated'), nativeToScVal(value.StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(8)), { type: 'address' })])])");
test('a refused entry sends the networks back to waiting, and a late answer changes nothing', () => withHeldTestnet(async () => {
  await go('index.html?account=CNONSENSE');
  const submit = (text) => browser.run(`(() => { const form = document.querySelector('#ask'); form.elements.subject.value = '${text}'; form.requestSubmit(); })()`);
  await submit('CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF');
  assert.deepEqual(await networks(), { testnet: 'asking', mainnet: 'asking' });
  await browser.run(`document.querySelector('#ask .go').removeAttribute('aria-disabled')`);
  await submit('CNONSENSE');
  assert.deepEqual(await networks(), { testnet: 'idle', mainnet: 'idle' });
  await browser.run(`new Promise((done) => { let turns = 0; const next = () => { for (const fail of (window.waiting ?? []).splice(0)) fail(); turns += 1; if (turns < 40) setTimeout(next, 100); else done(); }; next(); })`);
  assert.deepEqual(await networks(), { testnet: 'idle', mainnet: 'idle' });
  assert.match(await textOf('#report'), /That is not a contract address/);
}));

const LONG_NAME = FAKE_TESTNET.replace(JSON.stringify(HOSTILE), JSON.stringify('w'.repeat(200)));
test('a very long permission name stays inside a phone', () => withScript(LONG_NAME, async () => {
  await go(SOMEONE, { width: 390, height: 844 });
  await browser.until(`document.querySelector('.key')`);
  assert.ok(await browser.run('document.documentElement.scrollWidth <= innerWidth'));
}));

test('with two keys, the focus goes back to the key whose button was pressed', async () => {
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: TWO_KEYS });
  await go('index.html?account=CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF');
  await browser.until(`document.querySelectorAll('.key').length === 2`);
  const press = () => browser.run(`document.activeElement.click()`);
  const focused = () => browser.run(`[document.activeElement.className, document.activeElement.closest('.key')?.querySelector('code').title, document.activeElement.textContent]`);
  await browser.run(`document.querySelectorAll('.pick')[1].focus()`);
  await press();
  assert.deepEqual(await focused(), ['pick', '08'.repeat(32), 'Show all keys']);
  await press();
  assert.deepEqual(await focused(), ['pick', '08'.repeat(32), 'This is the bot’s key']);
  await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
});

const NO_ACCOUNT = `(() => {
  let sdk;
  Object.defineProperty(window, 'StellarSdk', { configurable: true, get: () => sdk, set: (value) => {
    sdk = value;
    value.rpc.Server.prototype.getLedgerEntries = async () => ({ latestLedger: 50, entries: [] });
    value.rpc.Server.prototype._simulateTransaction = async () => ({ latestLedger: 50, error: 'HostError: Error(Storage, MissingValue)' });
  } });
})()`;
test('a real address without a smart account is explained next to the field too', async () => {
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_ACCOUNT });
  await go('index.html?account=CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF');
  await browser.until(`!document.querySelector('#subject-error').hidden`);
  assert.match(await textOf('#subject-error'), /No OpenZeppelin smart account answers/);
  await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
});

// Answers from the fake account above on one network, and as told on the other. Every address asked is noted.
const oneNetwork = (host, elsewhere) => `${FAKE_TESTNET.replace('} });\n})()', `
    const { prototype } = value.rpc.Server;
    window.hosts = [];
    for (const name of ['getLedgerEntries', '_simulateTransaction']) {
      const answer = prototype[name];
      prototype[name] = async function ask(...args) {
        const { hostname } = new URL(String(this.serverURL));
        window.hosts.push(hostname);
        if (hostname === '${host}') return answer.apply(this, args);
        ${elsewhere}
      };
    }
  } });
})()`)}`;
const EMPTY = `if (name === 'getLedgerEntries') return { latestLedger: 50, entries: [] }; return { latestLedger: 50, error: 'HostError: Error(Storage, MissingValue)' };`;
const LOST = `throw new Error('Failed to fetch');`;
const withScript = async (source, work) => {
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source });
  try { await work(); } finally { await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
};
const networks = () => browser.run(`Object.fromEntries([...document.querySelectorAll('[data-net]')].map((node) => [node.dataset.net, node.dataset.state]))`);
const SOMEONE = 'index.html?account=CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';

for (const [name, elsewhere] of [['has no such account', EMPTY], ['is down', LOST]]) {
  test(`an account on mainnet is found and named so, when testnet ${name}`, () => withScript(oneNetwork('mainnet.sorobanrpc.com', elsewhere), async () => {
    await go(SOMEONE);
    await browser.until(`document.querySelector('.key')`, 20_000);
    assert.match(await textOf('#report .where'), /^Mainnet\s+CCEBVDYM…4HGF\s+1 of 1 permissions read/);
    assert.deepEqual(await networks(), { testnet: 'idle', mainnet: 'found' });
    await click('.pick');
    assert.match(await textOf('#report .where'), /^Mainnet/);
  }));
}

test('when mainnet is silent and testnet has no such account, the page does not say there is none', () => withScript(oneNetwork('nobody', `if (hostname === 'mainnet.sorobanrpc.com') { ${LOST} } ${EMPTY}`), async () => {
  await go(SOMEONE);
  await browser.until(`/Could not check/.test(document.querySelector('#report').innerText)`, 20_000);
  assert.match(await textOf('#report'), /Could not read mainnet, because the network could not be reached\. There is no such account on testnet\. Try again/);
  assert.equal(await browser.run(`document.querySelector('#subject-error').hidden`), true);
  assert.deepEqual(await networks(), { testnet: 'none', mainnet: 'silent' });
}));

test('our own examples are asked of testnet only', () => withScript(oneNetwork('soroban-testnet.stellar.org', LOST), async () => {
  await go('index.html');
  await click('[data-account]');
  await browser.until(`document.querySelector('.key')`, 20_000);
  assert.deepEqual(await browser.run('[...new Set(window.hosts)]'), ['soroban-testnet.stellar.org']);
}));

test('a network that was not asked is never said to have no such account', () => withScript(oneNetwork('nobody', LOST), async () => {
  await go('index.html');
  await click('[data-account]');
  await browser.until(`/Could not check/.test(document.querySelector('#report').innerText)`, 20_000);
  assert.match(await textOf('#report'), /Could not read testnet, because/);
  assert.doesNotMatch(await textOf('#report'), /mainnet|no such account/);
  assert.deepEqual(await networks(), { testnet: 'silent', mainnet: 'skipped' });
}));

test('testnet still answers the five calls the way it did when they were recorded', { skip: !LIVE && 'set LIVE=1 to use the network' }, async () => {
  await go('evidence.html');
  for (const [id, expected] of Object.entries(RECORDED)) {
    await choose(id);
    await click('#try .go');
    await browser.until(`document.querySelectorAll('.proof .live').length === 2`, 40_000);
    assert.deepEqual(await states(), expected, id);
    for (const name of ['open', 'guarded']) assert.match(await textOf(`#${name} .source`), /nothing sent, same outcome as/, `${id} ${name}`);
  }
});

test('testnet: our open account has a problem and our guarded one has none', { skip: !LIVE && 'set LIVE=1 to use the network' }, async () => {
  await go('index.html');
  for (const [index, answer] of [/This key can call every function of the Blend pool/, /No problem found by these checks\n(?![\s\S]*incomplete)/].entries()) {
    await browser.run(`document.querySelectorAll('[data-account]')[${index}].click()`);
    await browser.until(`document.querySelectorAll('[data-account]')[${index}].getAttribute('aria-pressed') === 'true' && document.querySelector('.key') && !document.querySelector('#ask .go').ariaDisabled`, 40_000);
    assert.match(await textOf('#report'), answer);
  }
});

test('testnet: previewing a signature shows the way around our guard before it exists', { skip: !LIVE && 'set LIVE=1 to use the network' }, async () => {
  await go('index.html');
  const both = () => browser.run(`['now', 'signed'].map((id) => document.getElementById(id).dataset.state)`);
  const done = `!document.querySelector('#sign .go').ariaDisabled && document.querySelectorAll('#sign ~ .scenes .live').length === 2`;
  await click('#sign .go');
  await browser.until(done, 40_000);
  assert.deepEqual(await both(), ['blocked', 'taken']);
  assert.match(await textOf('#signed .source'), /^Previewed[\s\S]*nothing sent: 1 new problem$/);
  await click('#sign input[value=guarded]');
  await browser.until(done, 40_000);
  assert.deepEqual(await both(), ['blocked', 'blocked']);
  assert.match(await textOf('#signed .source'), /no new problems$/);
});

for (const width of [390, 1440]) test(`testnet: at ${width}px a finished check leaves everything where it was`, { skip: !LIVE && 'set LIVE=1 to use the network' }, async () => {
  await go('index.html', { width, height: 900 });
  await browser.run('document.fonts.ready.then(() => 0)');
  const place = () => browser.run(`document.querySelector('#happened').getBoundingClientRect().top + scrollY`);
  const before = await place();
  for (const change of ['open', 'guarded']) {
    await click(`#sign input[value=${change}]`);
    if (change === 'open') await click('#sign .go');
    await browser.until(`!document.querySelector('#sign .go').ariaDisabled && document.querySelectorAll('.hero .live').length === 2`, 40_000);
    assert.ok(Math.abs(await place() - before) <= 2.1, `${change}: ${before} became ${await place()}`);
  }
});

test('testnet: a pasted transaction is previewed on its account, and other text is refused', { skip: !LIVE && 'set LIVE=1 to use the network' }, async () => {
  await go('index.html');
  const paste = (text) => browser.run(`(() => { const form = document.querySelector('#ask'); form.elements.subject.value = ${JSON.stringify(text)}; form.requestSubmit(); })()`);
  await paste(await browser.run(`JSON.parse(document.getElementById('demo').textContent).examples.open`));
  await browser.until(`/Permission 2 would be added/.test(document.querySelector('#report').innerText)`, 40_000);
  assert.ok(await browser.run(`((steps) => steps.length === 3 && steps.every((node) => node.offsetWidth > 130 && node.offsetHeight < 130))([...document.querySelectorAll('.path li')])`), 'a step of the picture is squeezed');
  assert.match(await textOf('#report'), /^Testnet[\s\S]*Signing this creates 1 problem[\s\S]*quick fix[\s\S]*New/);
  // Pick a key, then walk away while the answer is on its way: it must not take the focus back.
  await browser.run(`document.querySelector('#report .pick').focus()`);
  await browser.run(`document.activeElement.click()`);
  await browser.run(`document.querySelector('#subject').focus()`);
  await browser.until(`!document.querySelector('#ask .go').ariaDisabled && document.querySelector('#report .key')`, 40_000);
  assert.equal(await browser.run(`document.activeElement.id`), 'subject');
  await paste('not a transaction');
  await browser.until(`/Nothing to preview/.test(document.querySelector('#report').innerText)`);
});

// Testnet plays mainnet here, and the real testnet address answers "no such account".
const SWAPPED = `(() => {
  let sdk;
  window.hosts = [];
  Object.defineProperty(window, 'StellarSdk', { configurable: true, get: () => sdk, set: (value) => {
    sdk = value;
    const { prototype } = value.rpc.Server;
    const testnet = new value.rpc.Server('https://soroban-testnet.stellar.org');
    for (const name of ['getLedgerEntries', '_simulateTransaction']) {
      const answer = prototype[name];
      prototype[name] = async function ask(...args) {
        const { hostname } = new URL(String(this.serverURL));
        window.hosts.push(hostname);
        if (hostname === 'mainnet.sorobanrpc.com' && !window.gone) return answer.apply(testnet, args);
        ${EMPTY}
      };
    }
  } });
})()`;
test('testnet as mainnet: a change is previewed where its account is, and picking a key asks there only', { skip: !LIVE && 'set LIVE=1 to use the network' }, () => withScript(SWAPPED, async () => {
  await go('index.html?account=CNONSENSE'); // so that no example runs by itself
  await browser.run(`(() => { const form = document.querySelector('#ask'); form.elements.subject.value = JSON.parse(document.getElementById('demo').textContent).examples.open; form.requestSubmit(); })()`);
  await browser.until(`/would be added to .* on mainnet\\./.test(document.querySelector('#report').innerText)`, 40_000);
  await browser.run('window.hosts.length = 0');
  await click('#report .pick');
  await browser.until(`!document.querySelector('#ask .go').ariaDisabled && /Show all keys/.test(document.querySelector('#report').innerText)`, 40_000);
  assert.deepEqual(await browser.run('[...new Set(window.hosts)]'), ['mainnet.sorobanrpc.com']);
  // The account goes away before another key is picked: only mainnet was asked, so only mainnet is named.
  await browser.run(`window.gone = true`);
  await click('#report .pick');
  await browser.until(`!document.querySelector('#subject-error').hidden`, 40_000);
  assert.match(await textOf('#subject-error'), /answers at this address on mainnet\./);
}));
