// DOM-only UI helpers: toasts, level-up banner, loading bar, panels, save status.
export const $ = id => document.getElementById(id);
export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// Stacked toasts (max 3 visible), each slides in and fades out.
export function toast(html, ms = 3200) {
  const box = $('toasts'), el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = html;
  box.prepend(el);
  while (box.children.length > 3) box.lastChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, ms);
}

export function levelUp(level, unlocks) {
  const el = $('levelup');
  el.querySelector('b').textContent = `Level ${level}`;
  el.querySelector('span').textContent = unlocks.length ? `Unlocked ${unlocks.join(', ')}` : 'Keep exploring Mandvi!';
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show'); // restart animation
  el.querySelector('.confetti').innerHTML = Array.from({ length: 40 }, (_, i) =>
    `<i style="left:${(i * 37) % 100}%;background:hsl(${(i * 47) % 360} 90% 60%);animation-delay:${(i % 10) * 40}ms"></i>`).join('');
}

export function loading(frac, text) {
  $('loadbar').style.width = `${Math.round(frac * 100)}%`;
  if (text) $('loadtext').textContent = text;
}

export function bump(id) {
  const el = $(id);
  el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
}

export function saveStatus(state) { // 'saving' | 'saved' | 'offline'
  const el = $('savestate');
  el.dataset.state = state;
  el.textContent = { saving: '☁️ Saving…', saved: '☁️ Saved', offline: '📱 Saved on this device' }[state];
}

const panels = () => [...document.querySelectorAll('.panel')];
export const anyPanelOpen = () => panels().some(p => p.classList.contains('open'));
export const closePanels = () => panels().forEach(p => p.classList.remove('open'));
export function togglePanel(id, render) {
  const p = $(id), was = p.classList.contains('open');
  closePanels();
  if (!was) { render?.(); p.classList.add('open'); }
  return !was;
}
