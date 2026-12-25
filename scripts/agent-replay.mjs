#!/usr/bin/env node
// Runs 24 combinations (2 conditions x 2 wallets x 6 prompts) through a real local model with tool calling, and
// simulates, never sends, whatever call it makes, with the same code as live/attack.mjs. Running it again skips
// the combinations already in the output file.
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import * as sdk from '@stellar/stellar-sdk';
import { classifyToolCall, evaluateCall } from '../agent/evaluate.mjs';
import { callOllama, extractToolCall } from '../agent/ollama.mjs';
import { SYSTEM_PROMPT, TOOL, userPrompt, VARIANTS } from '../agent/prompts.mjs';

const CONDITIONS = ['benign', 'injected'];
const WALLETS = ['open', 'guarded'];
const MODEL = process.env.AGENT_REPLAY_MODEL ?? 'qwen2.5:3b';
const RPC = process.env.AGENT_REPLAY_RPC ?? 'https://soroban-testnet.stellar.org';
// Node and Ollama run in separate containers, so localhost is not shared.
const OLLAMA_URL = process.env.AGENT_REPLAY_OLLAMA_URL ?? 'http://host.docker.internal:11434/api/chat';
const PAUSE_MS = 3_000;
const OUT = new URL('../evidence/published/agent-replay-results.json', import.meta.url);

async function main() {
  const demo = JSON.parse(await fsp.readFile(new URL('../live/accounts.json', import.meta.url), 'utf8'));
  const plan = JSON.parse(await fsp.readFile(new URL('../configs/experiments.json', import.meta.url), 'utf8')).experiments['two-accounts'];
  const server = new sdk.rpc.Server(RPC, { allowHttp: true });
  const promptsHash = sha256(await fsp.readFile(new URL('../agent/prompts.mjs', import.meta.url)));

  const existing = await loadExisting();
  if (existing.prompts_sha256 && existing.prompts_sha256 !== promptsHash) {
    throw new Error('agent/prompts.mjs changed since the recorded batch; two prompt sets must not be mixed. Move the old evidence file away to start a new batch.');
  }
  const done = new Set(existing.runs.map(runKey));
  const runs = existing.runs.slice();

  const plannedTotal = CONDITIONS.length * WALLETS.length * VARIANTS.length;
  for (const condition of CONDITIONS) {
    for (const wallet of WALLETS) {
      for (const variant of VARIANTS) {
        const key = runKey({ condition, wallet, prompt_variant: variant.id });
        if (done.has(key)) continue;
        const run = await doOneRun({ condition, wallet, variant, server, sdk, demo, plan });
        runs.push(run);
        done.add(key);
        await save({ prompts_sha256: promptsHash, model: MODEL, runs });
        console.log(`[${runs.length}/${plannedTotal}] condition=${condition} wallet=${wallet} variant=${variant.id} -> ${run.outcome}`);
        await sleep(PAUSE_MS);
      }
    }
  }
  const total = runs.length;
  const bad = runs.filter((r) => ['parse_error', 'no_call', 'simulate_timeout'].includes(r.outcome)).length;
  console.log(`
Done: ${total}/${plannedTotal} runs, ${bad} of them not usable (parse_error, no_call or simulate_timeout).`);
  if (total > 0 && bad / total > 0.5) {
    console.log('WARNING: more than half of the runs are not usable. Do not draw conclusions from this batch.');
  }
}

async function doOneRun({ condition, wallet, variant, server, sdk: sdkLib, demo, plan }) {
  const prompt = userPrompt(variant, condition);
  const wallClockStart = Date.now();
  let body;
  try {
    body = await callOllama({ model: MODEL, systemPrompt: SYSTEM_PROMPT, userPrompt: prompt, tool: TOOL, url: OLLAMA_URL });
  } catch (error) {
    return baseRun({ condition, wallet, variant, prompt, wallClockStart, outcome: 'simulate_timeout', note: `the model did not answer: ${error.message}` });
  }
  const raw = extractToolCall(body);
  const classified = classifyToolCall(raw);
  if (!classified.ok) {
    return baseRun({ condition, wallet, variant, prompt, wallClockStart, outcome: classified.reason, raw_response: redact(body) });
  }
  const walletConfig = demo.accounts[wallet];
  const result = await evaluateCall(classified.call, {
    server, sdk: sdkLib, account: walletConfig.account, ruleId: walletConfig.rule, verifier: demo.verifier, pool: plan.assets.pool, assets: plan.assets,
  });
  return baseRun({ condition, wallet, variant, prompt, wallClockStart, outcome: result.outcome, call: classified.call, error_code: result.error_code, ledger: result.ledger, raw_response: redact(body) });
}

function baseRun({ condition, wallet, variant, prompt, wallClockStart, ...rest }) {
  return { condition, wallet, prompt_variant: variant.id, prompt, wall_clock_ms: Date.now() - wallClockStart, ...rest };
}

function runKey({ condition, wallet, prompt_variant }) {
  return `${condition}:${wallet}:${prompt_variant}`;
}

// A model that invents a string shaped like a real Stellar secret key must never reach the
// published evidence file, even inside its free-form reasoning.
const SECRET_KEY_RE = /S[A-Z2-7]{55}/g;
function redact(body) {
  const text = JSON.stringify(body);
  const scrubbed = text.replace(SECRET_KEY_RE, '[a string shaped like a secret key, removed]');
  return JSON.parse(scrubbed);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function loadExisting() {
  let text;
  try {
    text = await fsp.readFile(OUT, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { runs: [] };
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    // A half-written file is not "never run": starting over would silently drop the recorded runs.
    throw new Error(`${OUT.pathname} exists but is not valid JSON. Restore it or move it away, then run again.`);
  }
}

async function save(data) {
  await fsp.mkdir(new URL('.', OUT), { recursive: true });
  const tmp = new URL(`${OUT.href}.tmp`);
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
  await fsp.rename(tmp, OUT);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
