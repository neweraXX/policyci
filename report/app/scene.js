// Changes one picture: bot, gate, money, and the words under it.
import { GATE_SAYS, moneySays } from './outcomes.js';

export function show(name, { state, title, detail, chip = '', live = false }, ...source) {
  const scene = document.getElementById(name);
  const set = (selector, text) => { scene.querySelector(selector).textContent = text; };
  // The short texts for waiting and for failing must not pull up everything below.
  if (state === 'busy') scene.style.minHeight = `${scene.getBoundingClientRect().height}px`;
  scene.dataset.state = 'still';
  void scene.offsetWidth; // restarts the animation when the same state comes back
  scene.dataset.state = state;
  set('.coin', chip);
  if (!scene.classList.contains('two')) set('.gate span', GATE_SAYS[state] ?? '');
  set('.vault span', moneySays(state, live));
  set('.verdict', title);
  set('.detail', detail);
  scene.querySelector('.source').replaceChildren(...source);
  if (state !== 'busy' && state !== 'other') scene.style.minHeight = '';
}
