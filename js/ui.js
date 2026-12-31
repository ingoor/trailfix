// Small helpers for building the page.
export const $ = id => document.getElementById(id);

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;            // only used for the app's own drawings
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(9).filter(c => c != null && c !== false));
  return el;
}

let timer;
export function toast(text, action) {
  const el = $('toast');
  el.replaceChildren(h('span', {}, text), action ? h('button', { onclick: () => { el.hidden = true; action.run(); } }, action.label) : '');
  el.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { el.hidden = true; }, action ? 9000 : 5000);
}

let closing = null;
/** Opens the panel at the bottom. onClose runs when it is closed or replaced. */
export function sheet(title, content, { onClose, tall } = {}) {
  closeSheet();
  $('toast').hidden = true;
  closing = onClose || null;
  const el = $('sheet');
  el.className = tall ? 'tall' : '';
  el.replaceChildren(h('header', {}, h('h2', { tabIndex: -1 }, title), h('button', { className: 'close', ariaLabel: 'Close', onclick: closeSheet }, '✕')), h('div', { className: 'body' }, content));
  el.hidden = false;
  document.body.classList.add('has-sheet');
  el.querySelector('h2').focus({ preventScroll: true });
  return el;
}
export function closeSheet() {
  const fn = closing; closing = null;
  $('sheet').hidden = true;
  document.body.classList.remove('has-sheet');
  fn?.();
}

/** One question with a few answers. */
export function choice({ label, options, value, onpick }) {
  const buttons = options.map(([v, text]) => h('button', { type: 'button', className: 'chip', ariaPressed: String(v === value), onclick: () => { buttons.forEach((b, i) => { b.ariaPressed = String(options[i][0] === v); }); onpick(v); } }, text));
  return h('div', { className: 'field', role: 'group', ariaLabel: label }, h('p', { className: 'label' }, label), h('div', { className: 'chips' }, buttons));
}
export const km = m => m < 995 ? `${Math.round(m / 10) * 10 || Math.round(m)} m` : `${(m / 1000).toFixed(m < 9950 ? 1 : 0)} km`;
