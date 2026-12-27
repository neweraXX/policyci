// What `audit` found, boiled down for a reader: one conclusion, one state per permission, and each gap said once.
// Pure, and it judges nothing by itself: every state and sentence comes from the audit.

// Worst first. A permission is shown in the worst state any of the listed keys has it in.
export const STATES = { bad: 'Problem', unknown: 'Not judged', decide: 'Your call', full: 'Full control', ok: 'No problem found', off: 'Expired or unused' };
const ORDER = Object.keys(STATES);
export const byState = (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state);
const RANK = ['way-around', 'any-function', 'weak-guard', 'one-signer-is-enough'];
const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

/** The problems of one permission in the hands of one key. A way around a guard is a problem of the looser permission. */
export const problemsOf = ({ findings }, key, id) => findings.filter(({ keys, permissions }) => keys.includes(key) && permissions.at(-1) === id);

function gaps({ unknown }) {
  return new Set(unknown.map((text) => Number(/^permission (\d+)/.exec(text)?.[1] ?? NaN)));
}

export function stateOf(result, key, item) {
  if (problemsOf(result, key, item.id).length) return 'bad';
  if (item.expired) return 'off';
  if (item.reach === 'unknown') return 'unknown';
  if (item.unjudged) return 'decide'; // what it allows is known; whether that is right is not
  if (item.reach === 'everything') return 'full'; // even when who else can sign was not read: that gap is listed below
  return gaps(result).has(item.id) ? 'unknown' : 'ok';
}

/** Every permission shown, once, by number: with a key picked, only that key's. */
export function permissionMap(result, key) {
  const seen = new Map();
  const add = (id, name, state) => {
    if (!seen.has(id) || ORDER.indexOf(state) < ORDER.indexOf(seen.get(id).state)) seen.set(id, { id, name, state });
  };
  for (const { key: owner, permissions } of result.keys) for (const item of permissions) add(item.id, item.name, stateOf(result, owner, item));
  if (!key) for (const { id, name, open } of result.signerless) add(id, name, open ? 'unknown' : 'off');
  return [...seen.values()].sort((a, b) => a.id - b.id);
}

const worstFinding = ({ findings }) => [...findings].sort((a, b) => RANK.indexOf(a.id) - RANK.indexOf(b.id))[0];

/** The permission to look at first, with the key that holds it: the worst problem, or else one the reader has to decide on. */
export function focusOf(result) {
  const finding = worstFinding(result);
  for (const { key, permissions } of result.keys) {
    const item = permissions.find((each) => (finding ? finding.keys.includes(key) && each.id === finding.permissions.at(-1) : stateOf(result, key, each) === 'decide'));
    if (item) return { key, item, state: finding ? 'bad' : 'decide', around: finding?.id === 'way-around' ? finding.permissions[0] : null };
  }
  return null;
}

function worst(result, key) {
  const finding = worstFinding(result);
  const { item } = focusOf(result);
  const many = finding.keys.length > 1;
  const who = key ? 'This key' : many ? `${finding.keys.length} keys` : 'One key';
  if (finding.id === 'way-around') return `${who} can go around the guard`;
  if (finding.id === 'weak-guard') return `${who} ${many ? 'have' : 'has'} a guard that is too loose`;
  if (finding.id === 'one-signer-is-enough') return `One key is enough where ${item.signers > 1 ? `${item.signers} signers are` : 'more are'} listed`;
  if (item.reach === 'everything') return `${who} can do anything on this account`;
  return `${who} can call every function of ${item.on.length > 50 ? 'a contract' : item.on}`;
}

/** The one line to read, its tone, and the sentences under it. A check with gaps never sounds or looks clean. */
export function conclusion(result, key) {
  const { findings, unknown, permissions: { read, total } } = result;
  const map = permissionMap(result, key);
  const [unread, yours, full] = ['unknown', 'decide', 'full'].map((state) => map.filter((item) => item.state === state).length);
  const open = unread + yours;
  const onlyYours = yours > 0 && unknown.length === yours; // each of them is one sentence, so nothing else is missing
  const incomplete = unknown.length > 0 || read < total;
  const what = onlyYours ? `whether ${yours} of ${count(map.length, 'permission')} ${yours === 1 ? 'is' : 'are'} right is for you to decide` : open && `${open} of ${count(map.length, 'permission')} could not be judged`;
  const gap = incomplete ? `This check is incomplete${what ? `: ${what}` : ''}.` : null;
  const owner = full && !key ? `${count(full, 'permission')} ${full === 1 ? 'gives' : 'give'} full control. That is fine for the owner, not for a bot.` : null;
  if (findings.length) {
    const more = findings.length > 1 ? `And ${count(findings.length - 1, 'more problem')}, below.` : null;
    return { tone: 'bad', title: worst(result, key), notes: [more, gap].filter(Boolean) };
  }
  const title = onlyYours ? `${count(yours, 'permission')} ${yours === 1 ? 'needs' : 'need'} your judgement` : 'Not everything could be judged';
  if (incomplete) return { tone: 'unsure', title, notes: [gap, owner ?? (open < map.length ? 'No problem found in the rest.' : null)].filter(Boolean) };
  return { tone: 'ok', title: 'No problem found by these checks', notes: [owner].filter(Boolean) };
}

/** What signing a change does, as a title. A problem is only called solved if nothing new went unjudged. */
export function effect({ now, then, appears, goes }) {
  const blurred = then.unknown.some((text) => !now.unknown.includes(text));
  if (appears.length) return { tone: 'bad', title: `Signing this creates ${count(appears.length, 'problem')}` };
  if (goes.length && !blurred) return { tone: then.findings.length ? 'bad' : then.unknown.length ? 'unsure' : 'ok', title: `Signing this solves ${count(goes.length, 'problem')}` };
  const tone = then.findings.length ? 'bad' : then.unknown.length ? 'unsure' : 'ok';
  return { tone, title: 'Signing this creates no new problem that these checks can find' };
}

/** The same gap on several permissions, said once with their numbers. No sentence is dropped. */
export function groupGaps(unknown) {
  const groups = new Map();
  for (const text of unknown) {
    const [, id, rest] = /^permission (\d+):? (.+)$/s.exec(text) ?? [null, null, text];
    if (!groups.has(rest)) groups.set(rest, []);
    if (id !== null) groups.get(rest).push(Number(id));
  }
  return [...groups].map(([text, ids]) => ({ ids, text: text[0].toUpperCase() + text.slice(1) }));
}

/** A sentence in parts, so that a long address can be shown short, and ledgers get a duration (about 5 seconds each). `brief` drops the ledgers. */
export function readable(sentence, { brief = false } = {}) {
  const timed = sentence.replace(/every (\d+) ledgers/g, (all, ledgers) => {
    const hours = Math.round(ledgers / 720);
    const span = hours < 1 ? null : hours % 24 ? count(hours, 'hour') : count(hours / 24, 'day');
    if (span && brief) return `about every ${span.replace(/^1 /, '')}`;
    return span ? `every ${Number(ledgers).toLocaleString('en-US')} ledgers (about ${span})` : all;
  });
  return timed.split(/([CG][A-Z2-7]{55})/).filter(Boolean).map((text, index) => ({ text, address: /^[CG][A-Z2-7]{55}$/.test(text), index }));
}

/** What a permission lets happen, as a short title and a line under it: "Transfer up to 50 USDC", "every … ledgers, to anyone". */
export function consequence({ reach, may, on }) {
  if (reach === 'everything') return { reach: 'Anything', where: 'on this account' };
  if (reach === 'contract') return { reach: 'Every function', where: `on ${on}` };
  if (!may) return { reach: 'Nothing', where: 'its guard lists no function' };
  const [, what, often, whom] = /^(.+?)(?: (every .+)|, ((?:to|paid) .+))?$/s.exec(may);
  const place = on && !may.includes(on) ? `on ${on}` : null; // an amount already names its token
  return { reach: what[0].toUpperCase() + what.slice(1), where: [often ?? whom, place].filter(Boolean).join(', ') };
}
