// Shows what `audit` found, for one key or for all of them. The same view serves the check and the preview.
import { describe } from '../live/audit.mjs';
import { el } from './dom.js';
import { byState, conclusion, consequence, focusOf, groupGaps, permissionMap, problemsOf, readable, STATES, stateOf } from './summary.js';

const [FEWEST_TILES, MOST_TILES] = [3, 60];
export const short = (key) => (key.length > 20 ? `${key.slice(0, 8)}…${key.slice(-4)}` : key);
const sentence = (text, options) => readable(text, options).map((part) => (part.address ? el('code', { title: part.text }, short(part.text)) : part.text));
const capital = (text) => text[0].toUpperCase() + text.slice(1);
export const networkName = (network) => el('b', { class: `net ${network}` }, capital(network));
const mark = (state) => el('i', { class: `mark ${state}`, 'aria-hidden': 'true' });

function button(text, onClick) {
  const node = el('button', { type: 'button', class: 'pick' }, text);
  node.addEventListener('click', onClick);
  return node;
}

/** Who can do what through which permission, for the one to look at first. */
function path(result) {
  const focus = focusOf(result);
  if (!focus) return null;
  const { key, item, state, around } = focus;
  const { reach, where } = consequence(item);
  const step = (name, title, ...note) => el('li', { class: name }, el('b', {}, ...title), el('span', {}, ...note));
  return el(
    'ol', { class: `path ${state}` },
    step('from', ['Key ', el('code', { title: key }, short(key))], item.alone ? 'alone' : `with others, ${item.needed} signatures`),
    step('through', [item.name], around === null ? `through permission ${item.id}` : `permission ${item.id}, past the guard on permission ${around}`),
    step('to', sentence(reach), ...sentence(where, { brief: true })),
  );
}

/** The path to look at first, and one tile for each permission, so that the account is seen before any of it is read. */
function overview(result, items, added) {
  const first = path(result);
  if (items.length < FEWEST_TILES) return first && el('div', { class: 'overview' }, first);
  const legend = Object.entries(STATES).map(([state, label]) => [state, label, items.filter((item) => item.state === state).length])
    .filter(([, , total]) => total).map(([state, label, total]) => el('li', {}, mark(state), el('b', {}, String(total)), ` ${label}`));
  const tiles = items.length <= MOST_TILES && el('ol', { class: 'tiles-map', 'aria-hidden': 'true' }, ...items.map(({ id, name, state }) => (
    el('li', { class: `${state}${id === added ? ' added' : ''}`, title: `Permission ${id}, ${name}: ${STATES[state]}` }, String(id))
  )));
  return el('div', { class: 'overview' }, first, tiles || null, el('ul', { class: 'legend-map' }, ...legend));
}

function row({ ids, name, state, added, texts }) {
  const title = el('p', { class: 'name' }, el('b', {}, name), el('small', {}, `Permission${ids.length > 1 ? 's' : ''} ${ids.join(', ')}, ${STATES[state].toLowerCase()}`), added ? el('small', { class: 'new' }, 'New') : null);
  return el('li', { class: state }, mark(state), el('div', {}, title, ...texts.map((text) => el('p', {}, ...sentence(text)))));
}

function keyBlock(result, { key, permissions }, added, action) {
  const rows = permissions.map((item) => ({ ...item, state: stateOf(result, key, item) })).sort(byState).map((item) => {
    // An open permission is the problem as it is described. The other problems need their own sentence.
    const problems = problemsOf(result, key, item.id).filter(({ id }) => id !== 'any-function').map(({ text }) => text);
    return row({ ...item, ids: [item.id], added: item.id === added, texts: [...problems, `${capital(describe(item))}.`] });
  });
  // Many permissions that could not be judged say nearly the same: they fold into one line that names them.
  const unjudged = permissions.filter((item) => stateOf(result, key, item) === 'unknown');
  const folded = unjudged.length > 2 ? rows.splice(rows.findIndex((node) => node.className === 'unknown'), unjudged.length) : [];
  if (folded.length) {
    rows.splice(rows.filter((node) => node.className === 'bad').length, 0, el('li', { class: 'unknown' }, mark('unknown'), el(
      'details', {}, el('summary', {}, el('b', {}, `${folded.length} permissions not judged`), ' ', el('small', {}, unjudged.map(({ name }) => name).join(', '))), el('ul', {}, ...folded),
    )));
  }
  return el('div', { class: 'key' }, el('div', { class: 'key-head' }, el('h4', {}, 'Key ', el('code', { title: key }, short(key))), action), el('ul', {}, ...rows));
}

function keylessBlock(items, added) {
  if (!items.length) return null;
  const rows = [true, false].map((open) => items.filter((item) => item.open === open)).filter((same) => same.length).map((same) => row({
    ids: same.map(({ id }) => id), name: same.map(({ name }) => name).join(', '), state: same[0].open ? 'unknown' : 'off', added: same.some(({ id }) => id === added),
    texts: [same[0].open ? 'A policy these checks do not know decides who may use them, perhaps anyone.' : 'Their policies refuse a call that nobody signed.'],
  }));
  return el('div', { class: 'keyless' }, el('div', { class: 'key-head' }, el('h4', {}, 'No key listed')), el('ul', {}, ...rows));
}

function gapsBlock(unknown) {
  if (!unknown.length) return null;
  const rows = groupGaps(unknown).map(({ ids, text }) => el('li', {}, ids.length ? el('b', {}, `Permission${ids.length > 1 ? 's' : ''} ${ids.join(', ')}. `) : null, ...sentence(text)));
  return el('details', { class: 'gaps' }, el('summary', {}, `What could not be judged (${rows.length})`), el('ul', {}, ...rows));
}

/**
 * Without a key, full control is listed but not reported, since it may be the owner's. So it asks which key is the bot's.
 * `choose` is called with the key that was picked, or null for all. `effect` is what signing would do, for a preview.
 */
export function answer(result, { key, choose, network, scope, effect = null, added = null }) {
  const { tone, title, notes } = conclusion(result, key);
  const worstOf = (item) => item.permissions.map((each) => ({ state: stateOf(result, item.key, each) })).sort(byState)[0];
  const keys = [...result.keys].sort((a, b) => byState(worstOf(a), worstOf(b)));
  const said = effect && title !== effect.title ? [el('p', { class: 'after' }, `After that: ${title[0].toLowerCase()}${title.slice(1)}.`)] : [];
  return [
    el('p', { class: 'where' }, networkName(network), el('code', { title: result.account }, short(result.account)), el('span', {}, scope)),
    el('h3', { class: effect?.tone ?? tone }, effect?.title ?? title), ...said,
    notes.length ? el('p', { class: 'notes' }, notes.join(' ')) : null,
    overview(result, permissionMap(result, key), added),
    key ? null : el('div', { class: 'which' }, el('h4', {}, 'Which key is the bot’s?'), el('p', {}, 'Pick it for an exact answer. Full control is only reported as a problem once you say the key is the bot’s.')),
    ...keys.map((item) => keyBlock(result, item, added, key ? button('Show all keys', () => choose(null)) : button('This is the bot’s key', () => choose(item.key)))),
    key ? null : keylessBlock(result.signerless, added),
    gapsBlock(result.unknown),
  ].filter(Boolean);
}
