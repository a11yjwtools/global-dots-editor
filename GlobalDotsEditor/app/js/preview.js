/* Global Dots Editor - preview in its own window (e.g. on a second screen).
   It shows exactly what the editor window sends over a BroadcastChannel, and tells the editor which paragraph you click. */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ls = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setLs = (k, v) => { try { localStorage.setItem(k, v); } catch { } };

const ch = new BroadcastChannel('gd-preview');
let st = null, view = ls('gdPopView', 'braille'), fs = +ls('gdPopFs', '18') || 18, guides = ls('gdPopGuides', '1') !== '0', sigs = [];

function mk(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

function render() {
  if (!st) return;
  const host = $('#pages'); host.className = view + (guides ? ' guides' : ''); host.style.setProperty('--fs', fs + 'px');
  const P = st.page;
  while (host.children.length > st.pages.length) host.lastChild.remove();
  st.pages.forEach((rows, pi) => {
    const sig = view + '|' + P.cols + '|' + P.firstPageNumber + '|' + rows.map(r => r.text + r.b).join('~');
    if (sigs[pi] === sig && host.children[pi]) return;
    sigs[pi] = sig;
    const page = mk('div', 'page'); page.dataset.p = pi;
    const ph = mk('div', 'ph'); ph.append(mk('span', '', 'Page ' + (P.firstPageNumber + pi)), mk('span', '', `${P.rows} lines × ${P.cols} cells`)); page.append(ph);
    const ruler = mk('div', 'row ruler'); for (let c = 1; c <= P.cols; c++) ruler.append(mk('span', 'c', (c === 1 || c % 5 === 0 || c === P.cols) ? String(c) : '·')); page.append(ruler);
    rows.forEach((r, ri) => {
      const row = mk('div', 'row' + (r.pn ? ' pn' : '')); row.dataset.b = r.b; row.dataset.r = ri;
      let bad = false;
      for (let c = 0; c < P.cols; c++) {   // words with no sign are written as [WORD]: show them in red, like the editor does
        const chr = r.text[c] || ' '; if (chr === '[') bad = true;
        const sp = mk('span', (chr === ' ' ? 'c e' : 'c') + (bad ? ' bad' : ''), chr === ' ' ? '\u00a0' : chr); if (chr === ']') bad = false; row.append(sp);
      }
      page.append(row);
    });
    if (host.children[pi]) host.replaceChild(page, host.children[pi]); else host.append(page);
  });
  sigs.length = st.pages.length;
  $('#pageInfo').textContent = `${st.pages.length} page${st.pages.length > 1 ? 's' : ''}`;
  document.title = 'Global Dots preview' + (st.name ? ' - ' + st.name : '');
  highlight();
}
function highlight() {
  $$('#pages .row.hl').forEach(r => r.classList.remove('hl'));
  if (st) $$(`#pages .row[data-b="${st.sel}"]`).forEach(r => r.classList.add('hl'));
}
function ensureVisible() {   // keep the paragraph you are working on in view; never moves the window if it is already visible
  if (!st) return; const rows = $$(`#pages .row[data-b="${st.sel}"]`); if (!rows.length) return;
  const h = $('#pages').getBoundingClientRect(), a = rows[0].getBoundingClientRect(), z = rows[rows.length - 1].getBoundingClientRect();
  if (a.top >= h.top + 20 && z.bottom <= h.bottom - 20) return;
  (z.bottom - a.top < h.height - 60 ? rows[0] : rows[rows.length - 1]).scrollIntoView({ block: 'center' });
}
async function loadFont(buf) { try { const ff = new FontFace('MEPSBraille', buf); await ff.load(); document.fonts.add(ff); sigs = []; render(); } catch { } }

ch.onmessage = e => {
  const m = e.data || {};
  if (m.t === 'font' && m.buf) loadFont(m.buf);
  else if (m.t === 'state') { st = m; $('#pvMsg').hidden = true; render(); ensureVisible(); }
  else if (m.t === 'sel' && st) { st.sel = m.b; highlight(); if (m.scroll) ensureVisible(); }
  else if (m.t === 'close') window.close();
};
$('#pages').addEventListener('click', e => { const r = e.target.closest('.row'); if (r && +r.dataset.b >= 0) ch.postMessage({ t: 'select', b: +r.dataset.b }); });

$$('#viewSeg button').forEach(b => { b.classList.toggle('on', b.dataset.v === view); b.onclick = () => { view = b.dataset.v; setLs('gdPopView', view); $$('#viewSeg button').forEach(x => x.classList.toggle('on', x === b)); sigs = []; render(); }; });
$('#bGuides').classList.toggle('on', guides);
$('#bGuides').onclick = () => { guides = !guides; setLs('gdPopGuides', guides ? '1' : '0'); $('#bGuides').classList.toggle('on', guides); render(); };
$('#zIn').onclick = () => { fs = Math.min(48, fs + 2); setLs('gdPopFs', fs); render(); };
$('#zOut').onclick = () => { fs = Math.max(8, fs - 2); setLs('gdPopFs', fs); render(); };

/* remember where you put this window (for example on your second screen) */
setInterval(() => setLs('gdPopBounds', JSON.stringify({ x: window.screenX, y: window.screenY, w: window.innerWidth, h: window.innerHeight })), 1000);
window.addEventListener('beforeunload', () => ch.postMessage({ t: 'bye' }));

/* ask the editor for the current state (repeat until it answers: the editor may still be starting) */
ch.postMessage({ t: 'hello' });
const ask = setInterval(() => { if (st) clearInterval(ask); else ch.postMessage({ t: 'hello' }); }, 1500);
