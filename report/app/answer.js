// Shows what `audit` found, for one key or for all of them. The same view serves the check and the preview.
import { describe } from '../live/audit.mjs';
import { el } from './dom.js';

export const short = (key) => (key.length > 20 ? `${key.slice(0, 8)}…${key.slice(-4)}` : key);
const list = (kind, title, items) => (items.length ? el('div', { class: kind }, el('h4', {}, title), el('ul', {}, ...items.map((text) => el('li', {}, text)))) : null);

function button(text, onClick) {
  const node = el('button', { type: 'button', class: 'pick' }, text);
  node.addEventListener('click', onClick);
  return node;
}

function headline({ findings, unknown }, key) {
  const count = `${findings.length} problem${findings.length === 1 ? '' : 's'} found`;
  const found = findings.length ? (key && 'This key can do too much') || count : 'No problem found by these checks';
  return el('h3', { class: findings.length ? 'bad' : unknown.length ? '' : 'ok' }, unknown.length ? `${found}, but the check is incomplete` : found);
}

function keyBlock({ key, permissions }, action) {
  const rows = permissions.map((item) => el('li', {}, el('span', {}, item.name, el('small', {}, `Permission ${item.id}`)), el('span', {}, `${describe(item)}.`)));
  return el('div', { class: 'key' }, el('div', { class: 'key-head' }, el('h4', {}, 'Key ', el('code', { title: key }, short(key))), action), el('ul', {}, ...rows));
}

/**
 * Without a key, full control is listed but not reported, since it may be the owner's. So it asks which key is the bot's.
 * `choose` is called with the key that was picked, or null for all. `lead` goes under the headline.
 */
export function answer(result, key, choose, ...lead) {
  return [
    headline(result, key), ...lead,
    key ? null : el('p', { class: 'which' }, 'Which key is the bot’s? Pick it below for an exact answer. A key with full control is only reported once you say it is the bot’s.'),
    list('problems', 'What looks wrong', result.findings.map(({ text }) => text)), list('unknown', 'Not judged', result.unknown),
    ...result.keys.map((item) => keyBlock(item, key ? button('Show all keys', () => choose(null)) : button('This is the bot’s key', () => choose(item.key)))),
  ].filter(Boolean);
}
