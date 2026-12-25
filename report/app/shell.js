// Small things every page shares: the Evidence menu, copy buttons, and the gates that answer the pointer.
const holder = document.querySelector('.has-menu');
const toggle = holder.querySelector('button');
let closing;
const setOpen = (open) => {
  clearTimeout(closing);
  holder.classList.toggle('open', open);
  toggle.setAttribute('aria-expanded', String(open));
};
toggle.hidden = false;
toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
holder.addEventListener('pointerenter', ({ pointerType }) => { if (pointerType === 'mouse') setOpen(true); });
holder.addEventListener('pointerleave', ({ pointerType }) => { if (pointerType === 'mouse') closing = setTimeout(setOpen, 140, false); });
holder.addEventListener('focusout', ({ relatedTarget }) => { if (relatedTarget && !holder.contains(relatedTarget)) setOpen(false); });
holder.querySelector('.menu').addEventListener('click', ({ target }) => { if (target.closest('a')) setOpen(false); });
document.addEventListener('pointerdown', ({ target }) => { if (!holder.contains(target)) setOpen(false); });
document.addEventListener('keydown', ({ key }) => {
  if (key !== 'Escape' || !holder.classList.contains('open')) return;
  if (holder.querySelector('.menu').contains(document.activeElement)) toggle.focus();
  setOpen(false);
});

for (const pre of document.querySelectorAll('pre')) {
  const box = document.createElement('div');
  const button = document.createElement('button');
  box.className = 'copybox';
  Object.assign(button, { type: 'button', className: 'copy', textContent: 'Copy' });
  button.setAttribute('aria-live', 'polite');
  let back;
  button.addEventListener('click', async () => {
    let said = 'Copied';
    try { await navigator.clipboard.writeText(pre.textContent); } catch { said = 'Select and copy'; }
    button.textContent = said;
    button.classList.toggle('done', said === 'Copied');
    clearTimeout(back);
    back = setTimeout(() => { button.textContent = 'Copy'; button.classList.remove('done'); }, 1600);
  });
  pre.replaceWith(box);
  box.append(pre, button);
}

// The gate nearest the pointer lights up, with the line that leads to it. The style fades it out.
const REACH = 60;
const fields = [...document.querySelectorAll('.lines')].map((field) => ({
  svg: field.querySelector('svg'),
  gates: [...field.querySelectorAll('g[data-x]')].map((node) => ({ node, x: Number(node.dataset.x), y: Number(node.dataset.y) })),
  lit: null,
}));
let frame = 0;
document.addEventListener('pointermove', ({ pointerType, clientX, clientY }) => {
  if (pointerType !== 'mouse' || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    for (const field of fields) {
      const { left, top } = field.svg.getBoundingClientRect();
      let nearest = null;
      let best = REACH;
      for (const gate of field.gates) {
        const distance = Math.hypot(gate.x - (clientX - left), gate.y - (clientY - top));
        if (distance < best) { best = distance; nearest = gate.node; }
      }
      if (nearest === field.lit) continue;
      field.lit?.classList.remove('on');
      nearest?.classList.add('on');
      field.lit = nearest;
    }
  });
});
