// Work steps of the page: which step is open, progress, keyboard, links, large figures, printing.
// Works without WebGL; the 3D view (controller.js) follows through window.__motionControl.
const body = document.body;
const cards = Array.from(document.querySelectorAll('.card[data-n]'));
const ids = cards.map((c) => c.id.replace(/^step-/, ''));
const anchors = cards.map((c) => `#${c.id}`); // the addresses of the steps
// The browser scrolls to an element whose id is in the address, which would push the 3D view off the screen: with
// scripts on, the cards give up those ids and place() alone decides where a step opens. Without scripts they stay.
cards.forEach((c, i) => { c.id = `card-${ids[i]}`; });
history.scrollRestoration = 'manual';
const last = cards.length - 1;
const $ = (id) => document.getElementById(id);
const STORE = `${document.documentElement.dataset.store}-steps`;

let current = 0;
let done = new Set();
try {
  done = new Set((JSON.parse(localStorage.getItem(STORE) || '{}').done || []).filter((id) => ids.includes(id)));
} catch { /* private mode or damaged entry: start empty */ }

function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ done: [...done] }));
  } catch { /* the page still works, the marks last until it is closed */ }
}

function sync() {
  const total = last; // the first card is the introduction
  $('step-progress').textContent = `완료 ${done.size} / ${total}`;
  $('step-meter').style.width = `${(done.size / total) * 100}%`;
  $('step-now').textContent = current ? `${current} / ${total}단계` : '시작 전에';
  $('step-prev').disabled = current === 0;
  const isLast = current === last;
  $('step-next').disabled = isLast && done.has(ids[current]);
  $('step-next').textContent = current === 0 ? '1단계 시작 →' : done.has(ids[current]) ? (isLast ? '조립 끝' : '다음 단계 →') : isLast ? '완료' : '완료하고 다음 →';
  cards.forEach((card, i) => {
    card.classList.toggle('on', i === current);
    card.classList.toggle('done', done.has(ids[i]));
    const box = card.querySelector('.tick input');
    if (box) box.checked = done.has(ids[i]);
  });
  document.querySelectorAll('#step-list a').forEach((a) => {
    const n = Number(a.dataset.n);
    a.classList.toggle('done', done.has(ids[n]));
    if (n === current) a.setAttribute('aria-current', 'step');
    else a.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-open]').forEach((b) => {
    b.setAttribute('aria-pressed', b.dataset.open === body.dataset.mode ? 'true' : 'false');
  });
}

function setMode(mode) {
  body.dataset.mode = mode;
  body.dataset.step = String(current);
}

// Where every step opens: on a phone the 3D view at the top edge, on a wide screen the whole page from its top
const phone = window.matchMedia('(max-width: 900px)');
let placedAt = null;
function place() {
  const top = body.dataset.mode === 'steps' && phone.matches ? Math.round($('work').getBoundingClientRect().top + window.scrollY) : 0;
  window.scrollTo({ top, behavior: 'instant' });
  placedAt = window.scrollY;
}
// fonts change the height of the page head: place again, unless the reader has scrolled meanwhile
function settle() {
  if (placedAt !== null && Math.abs(window.scrollY - placedAt) < 2) place();
}

function remember(hash) {
  const state = { open: body.dataset.mode === 'overview' ? 'overview' : ids[current] };
  if (location.hash === hash) history.replaceState(state, '');
  else history.pushState(state, '', hash);
}

/** Open a step (number or id) or 'overview'. `write` puts it in the address and in the history of the browser. */
function open(target, { write = true, scroll = true, animate = true } = {}) {
  if (target === 'overview') {
    setMode('overview');
    sync();
    window.__motionControl?.showOverview();
    if (write) remember('#overview');
    if (scroll) place();
    return;
  }
  current = Math.max(0, Math.min(last, typeof target === 'number' ? target : ids.indexOf(target)));
  setMode('steps');
  sync();
  $('step-list-box').open = false;
  window.__motionControl?.showWorkStep(current, animate);
  if (write) remember(anchors[current]);
  if (scroll) {
    $('step-cards').scrollTop = 0;
    place();
  }
}

function mark(id, on) {
  if (on) done.add(id);
  else done.delete(id);
  save();
  sync();
}

function fromHash() {
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash === 'overview') return 'overview';
  if (hash === 'start') return 0;
  const m = /^step-(.+)$/.exec(hash);
  if (!m) return null;
  if (/^\d+$/.test(m[1])) return Number(m[1]);
  return ids.includes(m[1]) ? m[1] : null;
}

$('step-prev').addEventListener('click', () => open(current - 1));
$('step-next').addEventListener('click', () => {
  if (current > 0) mark(ids[current], true);
  if (current < last) open(current + 1);
});
document.querySelectorAll('.card .tick input').forEach((box) => {
  box.addEventListener('change', () => mark(box.value, box.checked));
});
$('btn-replay').addEventListener('click', () => window.__motionControl?.showWorkStep(current));
document.addEventListener('click', (ev) => {
  const tab = ev.target.closest('[data-open]');
  if (tab) {
    open(tab.dataset.open === 'overview' ? 'overview' : current);
    return;
  }
  const link = ev.target.closest('a[href^="#step-"], a[href="#start"]');
  if (link && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
    ev.preventDefault();
    open(link.hash === '#start' ? 0 : link.hash.slice(6));
  }
});
// Back, forward and an address typed by hand
window.addEventListener('popstate', (ev) => {
  const target = fromHash() ?? (location.hash ? null : ev.state?.open);
  if (target !== null && target !== undefined) open(target, { write: false });
  else if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
});

// Clearing the progress takes two presses
const reset = $('step-reset');
let armed = 0;
reset.addEventListener('click', () => {
  if (armed) {
    clearTimeout(armed);
    armed = 0;
    done.clear();
    save();
    sync();
  } else {
    armed = setTimeout(() => { armed = 0; label(); }, 4000);
  }
  label();
});
function label() {
  reset.textContent = armed ? '한 번 더 누르면 지워진다' : '완료 표시 지우기';
  reset.classList.toggle('arm', Boolean(armed));
}

// Figures open large; on a phone the large figure scrolls sideways
const box = $('figure-box');
document.addEventListener('click', (ev) => {
  const link = ev.target.closest('.diagrams a');
  if (!link || ev.ctrlKey || ev.metaKey || !box.showModal) return;
  ev.preventDefault();
  const img = link.querySelector('img');
  const big = $('figure-img');
  big.src = link.href;
  big.alt = img.alt;
  big.style.width = `max(100%, ${Math.min(980, Number(img.getAttribute('width')) * 1.2)}px)`;
  $('figure-cap').textContent = img.alt;
  box.showModal();
});
box.addEventListener('click', (ev) => {
  if (ev.target === box || ev.target.closest('.close')) box.close();
});

window.addEventListener('keydown', (ev) => {
  if (body.dataset.mode !== 'steps' || box.open || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const el = ev.target;
  if (el.matches?.('textarea, select, input:not([type="checkbox"])')) return;
  if (ev.code === 'ArrowRight' && current < last) open(current + 1);
  else if (ev.code === 'ArrowLeft' && current > 0) open(current - 1);
  else if (ev.code === 'KeyD' && current > 0) mark(ids[current], !done.has(ids[current]));
  else if (ev.code === 'Space' && !el.matches?.('button, a, summary, input')) window.__motionControl?.showWorkStep(current);
  else return;
  ev.preventDefault();
});

// Lazy images are not loaded when the browser prints: load them all first
async function loadAll() {
  const images = Array.from(document.querySelectorAll('img[loading="lazy"]'));
  await Promise.all(images.map((img) => {
    img.loading = 'eager';
    return img.decode().catch(() => {});
  }));
}
$('btn-print').addEventListener('click', async () => {
  await loadAll();
  window.print();
});
window.addEventListener('beforeprint', () => { loadAll(); });

window.__guide = { open, getState: () => ({ current, id: ids[current], done: [...done], mode: body.dataset.mode }) };
const wanted = fromHash();
const next = ids.findIndex((id, i) => i > 0 && !done.has(id));
const elsewhere = location.hash && wanted === null; // a link to the parts, the tests or the drawings
open(wanted ?? (done.size ? (next < 0 ? last : next) : 0), { write: false, scroll: false, animate: false });
if (elsewhere) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
else {
  if (wanted !== null || current > 0) place();
  history.replaceState({ open: body.dataset.mode === 'overview' ? 'overview' : ids[current] }, '');
  window.addEventListener('load', settle);
  document.fonts?.ready.then(settle);
}
document.documentElement.dataset.stepsReady = '1';
