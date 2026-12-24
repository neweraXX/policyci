// Drives the Chromium inside the Playwright image over its debugging protocol. No package beyond Node.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json',
};
const COMMAND_MS = 30_000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function serve(directory) {
  const server = http.createServer(async (request, response) => {
    const name = decodeURIComponent(request.url.split('?')[0]).replace(/\/$/, '/index.html');
    try {
      const body = await fs.readFile(path.join(directory, path.normalize(name)));
      response.writeHead(200, { 'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream' }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function findChromium(root = '/ms-playwright') {
  for await (const file of fs.glob(`${root}/chromium_headless_shell-*/*/{chrome-headless-shell,headless_shell}`)) return file;
  throw new Error('no headless Chromium here; run this with `make test-browser`');
}

/** One browser with one page. `errors` collects uncaught exceptions and console errors, CSP violations included. */
export async function openBrowser() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'chrome-'));
  const child = spawn(await findChromium(), ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let text = '';
    child.stderr.on('data', (chunk) => {
      text += chunk;
      const [, found] = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(text) ?? [];
      if (found) resolve(found);
    });
    child.on('exit', () => reject(new Error(`Chromium stopped: ${text.slice(-300)}`)));
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(targets.find(({ type }) => type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => { socket.onopen = resolve; });

  const waiting = new Map();
  // A browser that dies must fail the test that waits for it, not leave it waiting.
  child.on('exit', (code) => { for (const resolve of waiting.values()) resolve({ error: { message: `Chromium stopped with code ${code}` } }); });
  const errors = [];
  let nextId = 0;
  socket.onmessage = ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(data);
    if (id) { waiting.get(id)(error ? { error } : { result }); waiting.delete(id); }
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(params.entry.text);
  };
  const send = async (method, params = {}) => {
    nextId += 1;
    const id = nextId;
    const { result, error } = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ error: { message: `no answer in ${COMMAND_MS} ms` } }), COMMAND_MS);
      waiting.set(id, (answer) => { clearTimeout(timer); resolve(answer); });
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  };
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(`${domain}.enable`);

  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const until = async (expression, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await run(expression)) return;
    throw new Error(`still not true after ${ms} ms: ${expression}`);
  };
  return {
    errors, run, until, send,
    async open(url, { width = 1440, height = 900 } = {}) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url });
      await until(`location.href !== 'about:blank' && document.readyState === 'complete'`);
    },
    async press(key, code) {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
    },
    async close() { socket.close(); child.kill(); },
  };
}
