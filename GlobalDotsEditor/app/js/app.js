/* Global Dots Editor - user interface */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); } kids.flat().forEach(c => e.append(c && c.nodeType ? c : document.createTextNode(c == null ? '' : c))); return e; };

let GD_USER = ''; try { GD_USER = localStorage.getItem('gdUser') || ''; } catch { }
const API = {
  async req(path, opt = {}) {
    opt = { ...opt, headers: { ...(opt.headers || {}), ...(GD_USER ? { 'X-GD-User': encodeURIComponent(GD_USER) } : {}) } };
    let r; try { r = FOLDER ? await Local.req(path, opt) : await fetch(path, opt); } catch (e) { showOffline(e); throw e; }
    if (!r.ok) throw new Error((await r.text()) || r.status); return r;
  },
  json(p) { return this.req(p).then(r => r.json()); },
  text(p) { return this.req(p).then(r => r.text()); },
  post(p, body) { return this.req(p, { method: 'POST', headers: { 'X-GD-Client': '1', 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }); }
};

function showOffline(e) {
  const o = document.getElementById('offline'); if (!o || !o.hidden) return;
  const remote = !['localhost', '127.0.0.1', '[::1]', ''].includes(location.hostname);
  document.getElementById('offlineWhy').textContent = location.protocol === 'file:'
    ? 'This page was opened straight from the folder. It must be started with the launcher so the program can save your work.'
    : remote ? 'The team server does not answer (' + (e && e.message ? e.message : 'no answer') + '). Check your network connection, or ask whoever runs the server PC to start “Start Team Server.bat”. Your last saved work is safe on the server.'
      : 'The black program window was closed, or it stopped (' + (e && e.message ? e.message : 'no answer') + ').';
  o.hidden = false;
}

/* ------------------------------------------------------------------ state */
const S = {
  name: '', blocks: [], styles: cloneStyles(DEFAULT_STYLES), page: { ...DEFAULT_PAGE }, projectRules: '',
  baseRules: '', sharedRules: '', dict: null, layout: null, sel: 0, view: 'braille', fs: 16, settings: {},
  styleModel: new StyleModel(), wordModel: null, codegen: null, dirty: false, ollama: { ok: false, models: [] }, nextId: 1, editingStyle: 'main'
};
const styleMap = () => Object.fromEntries(S.styles.map(s => [s.id, s]));
const getStyle = id => S.styles.find(s => s.id === id) || S.styles[0];
const newBlock = (style = 'paragraph', text = '') => ({ id: S.nextId++, style, text });

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2200); }
function setStatus(msg) { $('#statusText').textContent = msg; }
function dialog(id) { const d = $(id); return new Promise(res => { d.addEventListener('close', () => res(d.returnValue), { once: true }); d.returnValue = 'cancel'; d.showModal(); }); }
async function message(title, body, buttons = [['OK', 'ok', true]]) {
  $('#msgTitle').textContent = title; $('#msgBody').textContent = body;
  const b = $('#msgBtns'); b.innerHTML = ''; buttons.forEach(([label, val, primary]) => b.append(el('button', { value: val, class: primary ? 'primary' : '' }, label)));
  return dialog('#dlgMsg');
}

/* ------------------------------------------------------------- dictionary */
function rebuildDict() {
  S.dict = buildDictionary([[parseRules(S.baseRules), 'base'], [parseRules(S.sharedRules), 'shared'], [parseRules(S.projectRules), 'project']]);
  S.codegen = new CodeGen(S.dict);
  S.wordModel = new WordModel(S.styleModel); S.wordModel.rebuild([...S.dict.words.keys()]);
  S.blocks.forEach(b => b._v = null);
}
function addEntryLine(word, code) { return code ? `1 [${word.toUpperCase()}]=${code} -` : `# SKIP ${word.toUpperCase()}`; }
async function skipWord(word) { await addEntry(word, '', shareNew()); toast(`“${word}” will be left out (no sign needed)`); }
async function addEntry(word, code, shared) {
  const line = addEntryLine(word, code);
  if (shared) { S.sharedRules = await (await API.post('/api/custom/append', line)).text(); }   // server merges, so colleagues' new signs are never overwritten
  else { S.projectRules = (S.projectRules.trimEnd() + '\n' + line).trim() + '\n'; }
  S.dirty = true; rebuildDict(); refreshAll(); scheduleSave(); toast(`Added ${word.toUpperCase()} = ${code}`);
}

/* ------------------------------------------------------------ compute/layout */
function ensureTranslated(b) {
  if (b._v === S.dict.version && b._t === b.text) return;
  const r = translate(b.text, S.dict); b._code = r.code; b._unk = r.unknown; b._chunks = r.chunks; b._bad = r.bad; b._skip = r.skip; b._v = S.dict.version; b._t = b.text;
}
function relayout() {
  S.blocks.forEach(ensureTranslated);
  S.layout = paginate(S.blocks.map(b => ({ style: b.style, code: b._code, chunks: b._chunks, text: b.text })), styleMap(), S.page);
}
function allUnknown() {
  const m = new Map();
  S.blocks.forEach((b, i) => { if (getStyle(b.style).pageBreak) return; (b._unk || []).forEach(u => { const k = u.word.toLowerCase(); if (!m.has(k)) m.set(k, { ...u, blocks: [] }); m.get(k).blocks.push(i); }); });
  return [...m.values()];
}

/* ----------------------------------------------------------------- preview */
let renderedPages = [];
function renderPreview() {
  relayout();
  const host = $('#pages'); host.className = S.view + (S.guides ? ' guides' : ''); host.style.setProperty('--fs', S.fs + 'px');
  const L = S.layout;
  while (host.children.length > L.pages.length) host.lastChild.remove();
  L.pages.forEach((pg, pi) => {
    const sig = S.view + '|' + S.page.cols + '|' + pg.rows.map(r => r.text + r.b).join('~');
    if (renderedPages[pi] === sig && host.children[pi]) return;
    renderedPages[pi] = sig;
    const page = el('div', { class: 'page', 'data-p': pi }, el('div', { class: 'ph' }, el('span', {}, 'Page ' + (S.page.firstPageNumber + pi)), el('span', {}, `${S.page.rows} lines × ${S.page.cols} cells`)));
    const ruler = el('div', { class: 'row ruler', title: 'Cell numbers' });
    for (let c = 1; c <= S.page.cols; c++) ruler.append(el('span', { class: 'c' }, (c === 1 || c % 5 === 0 || c === S.page.cols) ? String(c) : '·'));
    page.append(ruler);
    pg.rows.forEach((r, ri) => {
      const row = el('div', { class: 'row' + (r.pn ? ' pn' : ''), 'data-b': r.b, 'data-r': ri });
      const frag = document.createDocumentFragment();
      for (let c = 0; c < S.page.cols; c++) { const ch = r.text[c] || ' '; const sp = el('span', { class: ch === ' ' ? 'c e' : 'c' }); sp.textContent = ch === ' ' ?' ' : ch; frag.append(sp); }
      row.append(frag); page.append(row);
    });
    if (host.children[pi]) host.replaceChild(page, host.children[pi]); else host.append(page);
  });
  renderedPages.length = L.pages.length;
  highlight(S.sel, false);
  const unk = allUnknown().length, words = S.blocks.reduce((n, b) => n + (b.text.match(/\S+/g) || []).length, 0);
  $('#pageInfo').textContent = `${L.pages.length} page${L.pages.length > 1 ? 's' : ''}`;
  pvPush();
  $('#statusStats').textContent = `${S.blocks.length} blocks · ${words} words · ${unk ? unk + ' not in dictionary' : 'all words found'}`;
}
/* ---- where is the cursor in the braille page?  paragraph i, character pos  ->  { pg, row, a, b } (page, line, columns of the word) ---- */
function rowForCaret(i, pos) {
  if (!S.layout) return null;
  let last = null, first = null;
  for (let pi = 0; pi < S.layout.pages.length; pi++) {
    const rows = S.layout.pages[pi].rows;
    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri]; if (r.ib !== i || r.t !== 'text') continue;
      if (!first) first = { pg: pi, row: ri, a: 0, b: 0 };
      if (r.w) for (const w of r.w) if (pos >= w.s && pos < w.e) return { pg: pi, row: ri, a: w.a, b: w.b };
      if (r.ss !== undefined && r.ss <= pos) last = { pg: pi, row: ri, a: 0, b: 0, r };
    }
  }
  if (last) { const w = last.r.w && last.r.w[last.r.w.length - 1]; return { pg: last.pg, row: last.row, a: w ? w.a : 0, b: w ? w.b : 0 }; }   // the cursor is after the last word
  return first;
}
function caretPos(i) { const bel = blockAt(i), ta = bel && $('textarea', bel); return ta && document.activeElement === ta ? ta.selectionStart : (S.caret && S.caret.b === i ? S.caret.pos : 0); }
function curFor(i) { try { return rowForCaret(i, caretPos(i)); } catch { return null; } }
function pvCaret(force) {   // tell the Braille window where the cursor is (at most once per screen refresh)
  if (!PV.ch || !pvActive()) return;
  cancelAnimationFrame(pvCaret._q);
  pvCaret._q = requestAnimationFrame(() => {
    const i = S.sel, cur = curFor(i), sig = i + ':' + (cur ? cur.pg + '.' + cur.row + '.' + cur.a : '-');
    if (!force && sig === pvCaret._sig) return; pvCaret._sig = sig;
    pvSend({ t: 'sel', b: i, cur, scroll: true });
  });
}
function highlight(i, scroll) {
  pvCaret(true);
  $$('#pages .row.hl').forEach(r => r.classList.remove('hl'));
  const rows = $$(`#pages .row[data-b="${i}"]`); rows.forEach(r => r.classList.add('hl'));
  if (scroll && rows[0]) { const host = $('#pages'), r = rows[0].getBoundingClientRect(), h = host.getBoundingClientRect(); if (r.top < h.top + 20 || r.bottom > h.bottom - 20) rows[0].scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}

/* ------------------------------------------------------------------ editor */
function renderPalette() {
  for (const [host, withKey] of [[$('#palette'), true], [$('#ribbon'), false]]) {
    host.innerHTML = '';
    S.styles.forEach(st => host.append(el('button', Object.assign({ 'data-s': st.id, title: st.key ? st.name + '  (' + st.key + ')' : st.name, style: `--c:${st.color}`, class: (S.blocks[S.sel] && S.blocks[S.sel].style === st.id) ? 'on' : '', onmousedown: e => e.preventDefault(), onclick: () => applyStyle(st.id) }, st.key ? { 'aria-keyshortcuts': st.key } : {}), st.name, st.key ? el('i', {}, st.key) : '')));
  }
  renderKeys();
}
function applyStyle(id) {
  const b = S.blocks[S.sel]; if (!b) return;
  let pos = 0; try { const ta = $('textarea', blockAt(S.sel)); if (ta) pos = ta.selectionStart; } catch { }   // the cursor stays where it was
  b.style = id; S.editingStyle = id; changed(); renderBlocks(); renderPalette(); renderStyleForm(); focusBlock(S.sel, pos);
  const st = getStyle(id); toast('Style: ' + st.name);
}

/* ---- keyboard shortcuts for the styles ---- */
const KEY_FIXED = [['Ctrl+S', 'Save the project'], ['Ctrl+E', 'Export the .brl file'], ['Alt+P', 'Open or show the preview window'], ['Enter', 'New paragraph'], ['Arrow up / down at the edge of a paragraph', 'Move to the previous / next paragraph']];
const KEY_RESERVED = new Set(['Ctrl+S', 'Ctrl+E', 'Alt+P', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+X', 'Ctrl+C', 'Ctrl+V', 'Ctrl+A', 'Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+Q', 'Ctrl+R', 'Ctrl+F', 'Ctrl+P', 'Ctrl+L', 'Ctrl+D', 'Ctrl+H', 'Ctrl+J', 'Ctrl+K', 'Ctrl+O', 'Ctrl+U', 'Ctrl+B', 'Ctrl+I', 'Ctrl+G', 'Alt+D', 'Alt+F', 'Alt+E', 'Alt+F4',
  'Ctrl+1', 'Ctrl+2', 'Ctrl+3', 'Ctrl+4', 'Ctrl+5', 'Ctrl+6', 'Ctrl+7', 'Ctrl+8', 'Ctrl+9', 'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+W', 'Ctrl+Shift+Z']);
function chordOf(e) {   // "Ctrl+Alt+Shift+Key" from the physical key (so it does not depend on the keyboard language); null if it is not a usable shortcut
  if (e.metaKey || (e.getModifierState && e.getModifierState('AltGraph'))) return null;
  const m = /^(Key([A-Z])|Digit([0-9])|(F([1-9]|1[0-2])))$/.exec(e.code || ''); if (!m) return null;
  if (!e.ctrlKey && !e.altKey) return null;
  return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + (m[2] || m[3] || m[4]);
}
const styleOfKey = (k, exceptId) => k && S.styles.find(x => x.key === k && x.id !== exceptId);
function setStyleKey(id, k) {   // returns '' if done, or the reason it is not allowed
  const st = getStyle(id);
  if (k) {
    if (KEY_RESERVED.has(k)) return k + ' is already used by the program or by the browser. Choose another, for example Alt+1 or Ctrl+Alt+T.';
    const o = styleOfKey(k, id); if (o) return k + ' is already used by the style “' + o.name + '”. Clear that one first.';
  }
  st.key = k; styleChanged(false); renderPalette(); return '';
}
document.addEventListener('click', e => { if (e.target && e.target.id === 'bKeyReset') { S.styles.forEach(st => { const d = DEFAULT_STYLES.find(x => x.id === st.id); st.key = d ? d.key : ''; }); dedupeKeys(); styleChanged(false); renderPalette(); $('#keyMsg').textContent = 'Standard shortcuts restored.'; } });
function dedupeKeys() { const seen = new Set(); S.styles.forEach(st => { if (st.key && (seen.has(st.key) || KEY_RESERVED.has(st.key))) st.key = ''; if (st.key) seen.add(st.key); }); }
function renderKeys() {
  const f = $('#keyForm'); if (!f) return;
  const had = document.activeElement && f.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  f.innerHTML = '';
  S.styles.forEach(st => {
    const inp = el('input', { type: 'text', readonly: true, value: st.key || '', placeholder: 'no shortcut', 'data-id': st.id, 'aria-label': 'Shortcut for style ' + st.name + '. Press the new keys. Delete clears it.', class: 'keyin' });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Tab' || e.key === 'Escape') return;   // leave the box normally
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Delete' || e.key === 'Backspace') { setStyleKey(st.id, ''); inp.value = ''; $('#keyMsg').textContent = 'Shortcut of “' + st.name + '” removed.'; return; }
      if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(e.key)) return;
      const k = chordOf(e);
      if (!k) { $('#keyMsg').textContent = 'Use Ctrl or Alt together with a letter, a digit or F1–F12.'; return; }
      const why = setStyleKey(st.id, k); $('#keyMsg').textContent = why || '“' + st.name + '” = ' + k; if (!why) inp.value = k;
    });
    f.append(el('label', { class: 'keyrow' }, el('span', { style: `border-left:6px solid ${st.color}; padding-left:6px` }, st.name), inp));
  });
  if (had) { const x = $(`#keyForm input[data-id="${had}"]`); if (x) x.focus(); }
}
function runStyleKey(e) {   // true if the key press was a style shortcut
  if (document.querySelector('dialog[open]')) return false;
  const k = chordOf(e); const st = k && styleOfKey(k);
  if (!st) return false; e.preventDefault(); applyStyle(st.id); return true;
}

function renderBlocks() {
  const host = $('#blocks'), top = host.scrollTop; host.innerHTML = ''; S.editing = -1;
  S.blocks.forEach((b, i) => host.append(blockEl(b, i)));
  relayout(); refreshFormat(true);
  S.blocks.forEach((b, i) => updateChips(i));
  host.scrollTop = top; paintRange();
}
function blockEl(b, i) {
  const st = getStyle(b.style);
  const sel = el('select', { 'aria-label': 'Style of paragraph ' + (i + 1), onchange: e => { b.style = e.target.value; S.sel = i; S.editingStyle = b.style; changed(); renderBlocks(); renderPalette(); renderStyleForm(); } },
    S.styles.map(s => el('option', { value: s.id, selected: s.id === b.style }, s.name)));
  const ta = el('textarea', { rows: 1, placeholder: st.pageBreak ? '(page break)' : 'Type or paste text…', spellcheck: 'true', 'data-i': i, 'aria-label': 'Paragraph ' + (i + 1) + ', ' + st.name });
  ta.value = b.text;
  ta.addEventListener('input', () => { b.text = ta.value.replace(/\n/g, ' '); if (b.text !== ta.value) ta.value = b.text; autosize(ta); S.sel = i; syncLock = performance.now() + 350; changed(true); updateChips(i); suggestForBlock(i); });
  ta.addEventListener('click', () => alignPreview(i, true));
  ta.addEventListener('keyup', e => { if (/^(Arrow|Home|End|Page)/.test(e.key)) alignPreview(i, true); });
  ta.addEventListener('focus', () => { enterEdit(i); selectBlock(i); });
  ta.addEventListener('keydown', e => blockKey(e, i, ta));
  ta.addEventListener('paste', e => {
    const t = (e.clipboardData || window.clipboardData).getData('text');
    const sty = Object.fromEntries(S.styles.map(x => [x.name.toLowerCase(), x.id])), lines = t.split(/\r?\n/).map(x => x.trim()).filter(Boolean), tagged = lines.map(l => /^\{([^}]+)\}\s?(.*)$/.exec(l));
    if (lines.length && tagged.every(m => m && sty[m[1].toLowerCase()])) {   // "{Style} text" lines (copied from this editor): the paragraphs come back with their styles
      e.preventDefault(); const nb = tagged.map(m => newBlock(sty[m[1].toLowerCase()], m[2]));
      if (!b.text.trim()) S.blocks.splice(i, 1, ...nb); else S.blocks.splice(i + 1, 0, ...nb);
      S.sel = S.blocks.indexOf(nb[nb.length - 1]); changed(); renderBlocks(); focusBlock(S.sel, 'end'); return;
    }
    if (/\r?\n/.test(t.trim())) { e.preventDefault(); const parts = t.split(/\r?\n/).map(s => s.trim()).filter(Boolean); const s0 = ta.selectionStart, s1 = ta.selectionEnd; ta.value = ta.value.slice(0, s0) + parts[0] + ta.value.slice(s1); b.text = ta.value; parts.slice(1).forEach((p, k) => S.blocks.splice(i + 1 + k, 0, newBlock(b.style, p))); changed(); renderBlocks(); focusBlock(i + parts.length - 1); }
  });
  // the paragraph as it will be written: shown until you click it (then it turns into the edit box)
  const fmt = el('div', { class: 'fmt', tabindex: st.pageBreak ? -1 : 0, 'aria-label': 'Paragraph ' + (i + 1) + ', ' + st.name + '. Press Enter or click to edit.' });
  fmt.addEventListener('mousedown', e => {
    if (e.button !== 0 || st.pageBreak) return;
    const pos = caretFromPoint(e); e.preventDefault(); focusBlock(i, pos == null ? 'end' : pos);
  });
  fmt.addEventListener('focus', () => { if (!st.pageBreak) focusBlock(i, 0); });
  const tools = el('div', { class: 'tools' },
    el('button', { title: 'Move up', onclick: () => moveBlock(i, -1) }, '▲'), el('button', { title: 'Move down', onclick: () => moveBlock(i, 1) }, '▼'),
    el('button', { title: 'Insert block below', onclick: () => insertBlock(i + 1, b.style) }, '+'), el('button', { title: 'Delete block', onclick: () => deleteBlock(i) }, '✕'));
  const body = el('div', { class: 'body' }, fmt, ta);
  return el('div', { class: 'block' + (i === S.sel ? ' sel' : ''), style: `--c:${st.color}`, 'data-i': i },
    el('div', { class: 'left' }, el('div', { class: 'lrow' }, el('button', { class: 'selbtn', type: 'button', title: 'Select this paragraph. Click the handle of another paragraph to select everything in between, then Copy, Cut or Delete.', 'aria-label': 'Select paragraph ' + (i + 1), onmousedown: e => e.preventDefault(), onclick: () => { if (S.range && S.range.a === i && S.range.b === i) { clearRange(); focusBlock(i, 'end'); } else selectRange(S.range ? S.ra : i, i); } }, '☐'), sel)),
    el('div', { class: 'pg' }, el('div', { class: 'lead' }), body, el('div', { class: 'trail' })),
    el('div', { class: 'right' }, tools, el('div', { class: 'chips' })));
}

/* ---- the page view: the text laid out exactly like the braille page (same lines, indents, blank lines, boxes, pages) ---- */
const blockAt = i => $(`#blocks .block[data-i="${i}"]`);
function caretFromPoint(e) {   // where in the paragraph's text did you click? (so the cursor lands exactly there)
  const ln = e.target.closest && e.target.closest('.ln'); if (!ln) return null;
  const t = ln.querySelector('.t'), base = +ln.dataset.s || 0;
  if (!t) return ln.classList.contains('ph') ? 0 : null;
  let node = null, off = 0;
  if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(e.clientX, e.clientY); if (p) { node = p.offsetNode; off = p.offset; } }
  else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(e.clientX, e.clientY); if (r) { node = r.startContainer; off = r.startOffset; } }
  if (!node || !t.contains(node)) return base + t.textContent.length;   // clicked beside the text: end of that line
  if (node.nodeType !== 3) return base + (off ? t.textContent.length : 0);
  let idx = 0; const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { if (n === node) return base + idx + off; idx += n.nodeValue.length; }
  return base + t.textContent.length;
}
function enterEdit(i) {
  if (S.editing === i) return;
  const host = $('#blocks'), target = blockAt(i); if (!target) return;
  const before = target.getBoundingClientRect().top, prev = S.editing;
  S.editing = i;
  if (prev >= 0) { const pe = blockAt(prev); if (pe) { pe.classList.remove('editing'); pe._fb = null; } }
  target.classList.add('editing');
  refreshFormat();                                     // the paragraph we just left is drawn as it will be written
  autosize($('textarea', target));
  requestAnimationFrame(() => { const t = $('.body', target); if (t) $('.left', target).style.paddingTop = Math.max(0, Math.round(t.getBoundingClientRect().top - target.getBoundingClientRect().top)) + 'px'; });
  const after = target.getBoundingClientRect().top; if (Math.abs(after - before) > 1) host.scrollTop += after - before;   // keep what you clicked under the mouse
}
function markedText(host, b, ss, src) {   // the original words of one braille line; words with no sign are red, words that need no sign are grey
  const end = ss + src.length, marks = [...(b._bad || []).map(m => ({ ...m, k: 'bad' })), ...(b._skip || []).map(m => ({ ...m, k: 'skip' }))].sort((x, y) => x.s - y.s);
  let pos = ss;
  for (const m of marks) {
    if (m.e <= pos) continue; if (m.s >= end) break;
    const ms = Math.max(m.s, pos), me = Math.min(m.e, end);
    if (ms > pos) host.append(document.createTextNode(b.text.slice(pos, ms)));
    host.append(el('span', { class: m.k, title: m.k === 'bad' ? 'Not in the dictionary - nothing is written for it' : 'Needs no sign - nothing is written for it' }, b.text.slice(ms, me)));
    pos = me;
  }
  if (pos < end) host.append(document.createTextNode(b.text.slice(pos, end)));
}
function lineEl(x, b, fit) {
  const { r, ri } = x, d = el('div', { class: 'ln ' + r.t, 'data-n': ri + 1 });
  if (r.t === 'text') {
    const t = el('span', { class: 't' });
    if (r.src != null && r.src !== '…') markedText(t, b, r.ss, r.src); else t.textContent = r.src === '…' ? '…' : r.text.trim();
    d.dataset.s = r.ss || 0;
    if (r.center) { d.classList.add('ctr'); d.dataset.ind = 0; } else { d.style.paddingLeft = `calc(var(--cell) * ${r.ind})`; d.dataset.ind = r.ind; }
    d.append(t); fit.push(d);
  } else if (r.t === 'deco') {   // a line before / after (the box lines): drawn with the real braille dots
    d.style.paddingLeft = `calc(var(--cell) * ${r.d.indent})`;
    [...r.text.slice(r.d.indent, r.d.indent + r.d.width)].forEach(ch => d.append(el('span', { class: 'dc' }, ch)));
  } else d.textContent = '\u00a0';   // blank line (the double spacing after a paragraph, or a blank line before / after)
  return d;
}
function refreshFormat(force) {
  if (!S.layout) return;
  const cols = S.page.cols, host = $('#blocks'); host.style.setProperty('--cols', cols);
  const per = S.blocks.map(() => []);
  S.layout.pages.forEach((pg, pi) => pg.rows.forEach((r, ri) => { if (r.ib >= 0 && per[r.ib]) per[r.ib].push({ r, pi, ri }); }));
  const fit = [], moved = [];
  $$('#blocks .block').forEach((bel, i) => {
    const b = S.blocks[i]; if (!b) return; const st = getStyle(b.style), rows = per[i];
    const ft = rows.findIndex(x => x.r.t === 'text'); let lt = -1; rows.forEach((x, k) => { if (x.r.t === 'text') lt = k; });
    const parts = { lead: ft < 0 ? rows : rows.slice(0, ft), body: ft < 0 ? [] : rows.slice(ft, lt + 1), trail: ft < 0 ? [] : rows.slice(lt + 1) };
    const marks = JSON.stringify([b._bad, b._skip]) + '#' + b.text + '#' + st.name;
    bel._fb = bel._fb || {};
    for (const [slot, list] of Object.entries(parts)) {
      if (slot === 'body' && bel.classList.contains('editing')) continue;   // the paragraph you are typing in is an edit box
      const sig = list.map(x => `${x.pi}.${x.ri}.${x.r.t}.${x.r.ind}.${x.r.center ? 1 : 0}.${x.r.ss}.${x.r.src}.${x.r.text.trimEnd()}`).join('¦') + (slot === 'body' ? marks + (ft < 0) + st.pageBreak : '');
      if (!force && bel._fb[slot] === sig) continue; bel._fb[slot] = sig;
      const target = slot === 'body' ? $('.fmt', bel) : $('.' + slot, bel); target.textContent = '';
      list.forEach(x => { if (x.ri === 0) target.append(el('div', { class: 'pgsep', role: 'separator', 'aria-label': 'Page ' + (S.page.firstPageNumber + x.pi) }, el('span', {}, 'Page ' + (S.page.firstPageNumber + x.pi)))); target.append(lineEl(x, b, fit)); });
      if (slot === 'body' && !list.length) {   // a paragraph that writes nothing: empty, a page break, or only words without a sign
        target.append(st.pageBreak ? el('div', { class: 'ln pbk' }, '── page break ──')
          : b.text.trim() ? el('div', { class: 'ln nout', 'data-s': 0 }, el('span', { class: 't' }, b.text), el('em', {}, '  nothing is written (no sign for these words)'))
          : el('div', { class: 'ln ph', 'data-s': 0 }, 'Type or paste text…'));
      }
      if (!moved.includes(bel)) moved.push(bel);
    }
    // the edit box uses the same indents as the page
    const ta = $('textarea', bel), ind1 = st.indent1 | 0, ind2 = st.indent2 | 0;
    if (st.align === 'center') { ta.style.paddingLeft = '0'; ta.style.textIndent = '0'; ta.style.textAlign = 'center'; }
    else { ta.style.paddingLeft = `calc(var(--cell) * ${ind2})`; ta.style.textIndent = `calc(var(--cell) * ${ind1 - ind2})`; ta.style.textAlign = 'left'; }
    bel.style.setProperty('--c', st.color);
  });
  requestAnimationFrame(() => {
    // the style box sits next to the first line of text, not next to the blank lines above it
    moved.forEach(bel => { const t = bel.classList.contains('editing') ? $('.body', bel) : $('.fmt .ln', bel); if (t) $('.left', bel).style.paddingTop = Math.max(0, Math.round(t.getBoundingClientRect().top - bel.getBoundingClientRect().top)) + 'px'; });
    fitLines(fit);
  });
}
function fitLines(list) {   // a line whose words are wider than the braille line it stands for is shrunk a little so the page keeps its shape
  const cellPx = (() => { const f = $('#blocks .fmt'); return f && f.clientWidth ? f.clientWidth / S.page.cols : 0; })(); if (!cellPx) return;
  const reads = list.filter(d => d.isConnected).map(d => { const t = d.firstChild, avail = (S.page.cols - (+d.dataset.ind || 0)) * cellPx; return [t, t.offsetWidth, avail]; });
  reads.forEach(([t, w, avail]) => { t.style.fontSize = w > avail ? Math.max(55, Math.floor(avail / w * 100)) + '%' : ''; });
}
function autosize(ta) { if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.max(32, ta.scrollHeight + 2) + 'px'; }
function blockKey(e, i, ta) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const rest = ta.value.slice(ta.selectionStart); S.blocks[i].text = ta.value.slice(0, ta.selectionStart); insertBlock(i + 1, S.blocks[i].style, rest); focusBlock(i + 1, 0); }
  else if (e.key === 'Enter') e.preventDefault();
  else if (e.key === 'Backspace' && !ta.value && S.blocks.length > 1) { e.preventDefault(); deleteBlock(i); focusBlock(Math.max(0, i - 1), 'end'); }
  else if (e.shiftKey && !e.ctrlKey && e.key === 'ArrowDown' && ta.selectionEnd === ta.value.length && i < S.blocks.length - 1) { e.preventDefault(); selectRange(i, i + 1); }
  else if (e.shiftKey && !e.ctrlKey && e.key === 'ArrowUp' && ta.selectionStart === 0 && i > 0) { e.preventDefault(); selectRange(i, i - 1); }
  else if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'a' && (!ta.value || (ta.selectionStart === 0 && ta.selectionEnd === ta.value.length)) && S.blocks.length > 1) { e.preventDefault(); selectRange(0, S.blocks.length - 1); }
  else if (e.key === 'ArrowUp' && ta.selectionStart === 0 && i > 0) { e.preventDefault(); focusBlock(i - 1, 'end'); }
  else if (e.key === 'ArrowDown' && ta.selectionStart === ta.value.length && i < S.blocks.length - 1) { e.preventDefault(); focusBlock(i + 1, 0); }
}
function focusBlock(i, pos) { const bel = blockAt(i); if (!bel || getStyle((S.blocks[i] || {}).style).pageBreak) { selectBlock(i); return; } enterEdit(i); const ta = $('textarea', bel); ta.focus({ preventScroll: false }); if (pos === 'end') ta.setSelectionRange(ta.value.length, ta.value.length); else if (typeof pos === 'number') { const p = Math.min(pos, ta.value.length); ta.setSelectionRange(p, p); } }
function selectBlock(i) {
  S.sel = i; $$('#blocks .block').forEach((b, k) => b.classList.toggle('sel', k === i));
  S.editingStyle = (S.blocks[i] || {}).style || S.editingStyle; renderPalette(); renderStyleForm(); highlight(i, false); renderAssistBlock(); renderAssistUnknown(); alignPreview(i, false);
  clearTimeout(selectBlock._t); selectBlock._t = setTimeout(() => { if (S.sel === i) { syncLock = 0; alignPreview(i, false); } }, 180);   // again after the browser has scrolled the text into view
}
/* ---- undo / redo (Ctrl+Z, Ctrl+Y): every edit of the text, a style or a paragraph move/delete; typing in bursts counts as one step ---- */
const U = { stack: [], redo: [], cur: null, typing: false, t: 0, tb: -1, busy: false };
function snapNow() { const a = document.activeElement; return { blocks: S.blocks.map(b => ({ id: b.id, style: b.style, text: b.text })), sel: S.sel, pos: a && a.tagName === 'TEXTAREA' && a.closest('#blocks') ? a.selectionStart : 0 }; }
const sameSnap = (a, b) => a.blocks.length === b.blocks.length && a.blocks.every((x, k) => x.id === b.blocks[k].id && x.style === b.blocks[k].style && x.text === b.blocks[k].text);
function undoReset() { U.stack = []; U.redo = []; U.cur = snapNow(); U.typing = false; }
function undoCommit(typing) {
  if (U.busy || !S.blocks.length) return; const cur = snapNow();
  if (!U.cur) { U.cur = cur; return; }
  if (sameSnap(U.cur, cur)) { U.cur.sel = cur.sel; U.cur.pos = cur.pos; return; }
  const now = performance.now();
  if (!(typing && U.typing && U.tb === S.sel && now - U.t < 1000)) { U.stack.push(U.cur); if (U.stack.length > 300) U.stack.shift(); }
  U.cur = cur; U.typing = !!typing; U.tb = S.sel; U.t = now; U.redo = [];
}
function restoreSnap(sn) {
  U.busy = true; try {
    S.blocks = sn.blocks.map(b => ({ id: b.id, style: b.style, text: b.text })); S.sel = Math.max(0, Math.min(sn.sel, S.blocks.length - 1)); S.range = null; U.cur = sn; U.typing = false;
    changed(); renderBlocks(); renderPalette(); focusBlock(S.sel, sn.pos);
  } finally { U.busy = false; }
}
function undo() { if (!U.stack.length) { toast('Nothing to undo'); return; } U.redo.push(U.cur); restoreSnap(U.stack.pop()); toast('Undone'); }
function redo() { if (!U.redo.length) { toast('Nothing to redo'); return; } U.stack.push(U.cur); restoreSnap(U.redo.pop()); toast('Redone'); }

/* ---- several paragraphs selected at once: Shift+click, drag across paragraphs, Shift+Up/Down at the edge of a paragraph, Ctrl+A ---- */
S.range = null; S.ra = 0; S.rf = 0;
function paintRange() { const r = S.range; const bar = $('#selBar'); if (bar) { bar.hidden = !r; if (r) $('#selCount').textContent = (r.b - r.a + 1) + ' paragraph' + (r.b > r.a ? 's' : '') + ' selected'; }
  $$('#blocks .block .selbtn').forEach((b, k) => { const on = !!r && k >= r.a && k <= r.b; b.textContent = on ? '☑' : '☐'; }); $$('#blocks .block').forEach((b, k) => b.classList.toggle('msel', !!r && k >= r.a && k <= r.b)); $('#blocks').classList.toggle('ranging', !!r); }
function selectRange(anchor, focus) {
  anchor = Math.max(0, Math.min(anchor, S.blocks.length - 1)); focus = Math.max(0, Math.min(focus, S.blocks.length - 1));
  S.ra = anchor; S.rf = focus; S.range = { a: Math.min(anchor, focus), b: Math.max(anchor, focus) }; paintRange();
  const host = $('#blocks'); host.tabIndex = -1; host.focus({ preventScroll: true }); try { getSelection().removeAllRanges(); } catch { }
  const bl = blockAt(focus); if (bl) bl.scrollIntoView({ block: 'nearest' });
  const n = S.range.b - S.range.a + 1; setStatus(`${n} paragraph${n > 1 ? 's' : ''} selected - Ctrl+C copy, Ctrl+X cut, Delete remove, Esc cancel`);
}
function clearRange() { if (!S.range) return; S.range = null; paintRange(); }
function copyRange(cut) {
  if (!S.range) return; const txt = rangeText(), n = S.range.b - S.range.a + 1;
  const done = () => { toast((cut ? 'Cut ' : 'Copied ') + n + ' paragraph' + (n > 1 ? 's' : '')); if (cut) deleteRange(); };
  const fallback = () => { const t = el('textarea', { style: 'position:fixed;left:-999px;top:0' }); t.value = txt; document.body.append(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { } t.remove(); ok ? done() : message('Could not copy', 'Your browser did not allow copying. Press Ctrl+C instead.'); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, fallback); else fallback();
}
const rangeText = () => S.blocks.slice(S.range.a, S.range.b + 1).map(b => `{${getStyle(b.style).name}} ${b.text}`).join('\r\n') + '\r\n';
function deleteRange() {
  if (!S.range) return; const { a, b } = S.range, n = b - a + 1; S.blocks.splice(a, n); if (!S.blocks.length) S.blocks = [newBlock('paragraph')];
  S.range = null; S.sel = Math.min(a, S.blocks.length - 1); changed(); renderBlocks(); focusBlock(S.sel, 0); toast(`${n} paragraph${n > 1 ? 's' : ''} deleted (Ctrl+Z undoes)`);
}
$('#selCopy').onclick = () => copyRange(false); $('#selCut').onclick = () => copyRange(true); $('#selDel').onclick = deleteRange;
$('#selNone').onclick = () => { const i = S.rf; clearRange(); focusBlock(i, 'end'); };
(function () {
  const host = $('#blocks'); let drag = null;
  host.addEventListener('mousedown', e => {
    const bl = e.target.closest('.block'); if (!bl || e.button !== 0) return; const i = +bl.dataset.i;
    if (e.target.closest('.tools, select, button, .chips')) return;
    if (e.shiftKey && i !== (S.range ? S.ra : S.sel)) { e.preventDefault(); selectRange(S.range ? S.ra : S.sel, i); return; }
    clearRange(); drag = { i };
  }, true);
  document.addEventListener('mousemove', e => {
    if (!drag || !(e.buttons & 1)) { if (drag && !(e.buttons & 1)) drag = null; return; }
    const t = document.elementFromPoint(e.clientX, e.clientY), bl = t && t.closest && t.closest('#blocks .block'); if (!bl) return;
    const j = +bl.dataset.i; if (j !== drag.i || S.range) { if (!S.range || S.rf !== j) selectRange(drag.i, j); }
  });
  document.addEventListener('mouseup', () => { drag = null; });
  host.addEventListener('keydown', e => {
    if (!S.range || (e.target !== host)) return;
    const k = e.key;
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteRange(); }
    else if (k === 'Escape') { e.preventDefault(); const i = S.rf; clearRange(); focusBlock(i, 'end'); }
    else if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); const d = k === 'ArrowDown' ? 1 : -1; if (e.shiftKey) selectRange(S.ra, S.rf + d); else { const i = Math.max(0, Math.min(S.blocks.length - 1, S.rf + d)); clearRange(); focusBlock(i, d > 0 ? 0 : 'end'); } }
    else if (e.ctrlKey && k.toLowerCase() === 'a') { e.preventDefault(); selectRange(0, S.blocks.length - 1); }
    else if (e.ctrlKey || e.altKey || k === 'Shift' || k === 'Control' || k === 'Alt' || /^F\d+$/.test(k) || k === 'Tab') { /* shortcuts and Tab keep working */ }
    else if (k === 'Enter' || k.length === 1) { e.preventDefault(); const i = S.rf; clearRange(); focusBlock(i, 'end'); }
  });
  const ours = () => S.range && !(document.activeElement && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) && !document.querySelector('dialog[open]');
  document.addEventListener('copy', e => { if (!ours()) return; e.clipboardData.setData('text/plain', rangeText()); e.preventDefault(); toast('Copied ' + (S.range.b - S.range.a + 1) + ' paragraph(s)'); });
  document.addEventListener('cut', e => { if (!ours()) return; e.clipboardData.setData('text/plain', rangeText()); e.preventDefault(); deleteRange(); });
})();
function insertBlock(at, style, text = '') { S.blocks.splice(at, 0, newBlock(style, text)); S.sel = at; changed(); renderBlocks(); focusBlock(at); }
function deleteBlock(i) { if (S.blocks.length === 1) { S.blocks[0].text = ''; } else S.blocks.splice(i, 1); S.sel = Math.min(S.sel, S.blocks.length - 1); changed(); renderBlocks(); }
function moveBlock(i, d) { const j = i + d; if (j < 0 || j >= S.blocks.length) return; [S.blocks[i], S.blocks[j]] = [S.blocks[j], S.blocks[i]]; S.sel = j; changed(); renderBlocks(); }

function updateChips(i) {
  const b = S.blocks[i], host = $(`#blocks .block[data-i="${i}"] .chips`); if (!host) return;
  ensureTranslated(b); host.innerHTML = '';
  (b._unk || []).forEach(u => {
    host.append(el('button', { class: 'chip', title: 'Not in the dictionary - click to add or get suggestions', onclick: () => { openAdd(u.word); } }, '⚠ ' + u.word));
    if (u.type === 'word') host.append(el('button', { class: 'chip next', title: 'This word needs no sign - leave it out', onclick: () => skipWord(u.word) }, '∅ skip'));
    const sim = similarEntries(u.word, S.dict, 1)[0];
    if (sim) host.append(el('button', { class: 'chip sug', title: `${sim.why}: use ${sim.key}`, onclick: () => useExisting(u.word, sim) }, `→ ${sim.key}`));
  });
}

/* ------------------------------------------------------ AI (from scratch) */
const shareNew = () => $('#shareNew').checked;
let sugTimer;
function suggestForBlock() { clearTimeout(sugTimer); sugTimer = setTimeout(() => { renderAssistBlock(); renderAssistUnknown(); }, 350); }
function advisor() { if (!S.advisor || S.advisor.dict !== S.dict) S.advisor = new DesignAdvisor(S.dict, S.codegen); return S.advisor; }
const KIND = { same: 'same sign', doer: 'person + verb', opposite: 'mirror', arrow: 'arrow', shape: 'dot shape', repeat: 'repeat', join: 'joined signs', pattern: 'pattern', new: 'new pattern', ollama: 'Ollama' };
function ideaRow(word, idea) {
  return el('div', { class: 'idea' },
    el('span', { class: 'g', title: 'How it looks in braille' }, idea.code),
    el('span', {}, el('span', { class: 'a' }, idea.code), el('span', { class: 'kind ' + idea.kind }, KIND[idea.kind] || idea.kind)),
    el('button', { class: 'sm primary', title: 'Add this sign to the dictionary for ' + word, onclick: () => addEntry(word, idea.code, shareNew()) }, 'Use'),
    el('span', { class: 'w' }, idea.why));
}
function renderAssistBlock() {
  const host = $('#aiBlock'); host.innerHTML = '';
  const b = S.blocks[S.sel]; if (!b || !S.wordModel) return;
  if (S.styleModel.ready()) {
    const pred = S.styleModel.predict(b.text);
    host.append(el('div', { class: 'note' }, 'Style suggestion (learned from your saved projects):'));
    const row = el('div', { class: 'btnrow' });
    pred.forEach(p => { const st = S.styles.find(s => s.id === p.style); if (st) row.append(el('button', { class: 'sm', onclick: () => applyStyle(st.id) }, `${st.name} ${Math.round(p.p * 100)}%`)); });
    host.append(row);
  } else host.append(el('div', { class: 'note' }, `Style learning: ${S.styleModel.n}/8 examples. Save a few projects and I will start suggesting styles.`));
  const w = words(b.text), endsSpace = /\s$/.test(b.text);
  const nxt = S.wordModel.next(endsSpace ? w[w.length - 1] : w[w.length - 2], endsSpace ? '' : w[w.length - 1], 6);
  if (nxt.length) { host.append(el('div', { class: 'note' }, 'Next word:')); const row = el('div', { class: 'btnrow' }); nxt.forEach(x => row.append(el('button', { class: 'sm', onmousedown: e => e.preventDefault(), onclick: () => { const t = b.text; b.text = (endsSpace || !t ? t : t.replace(/\S+$/, '')) + x + ' '; changed(); renderBlocks(); focusBlock(S.sel, 'end'); } }, x))); host.append(row); }
  host.append(el('div', { class: 'btnrow' }, el('button', { class: 'sm', onclick: () => askRewrite() }, '✨ Ask Ollama: reword using dictionary words')), el('div', { id: 'aiOut' }));
}
function renderAssistUnknown() {
  const host = $('#aiUnknown'); if (!host || !S.dict) return; host.innerHTML = ''; const list = allUnknown(); $('#unkCount').textContent = $('#tabUnk').textContent = list.length || '';
  if (!list.length) { host.append(el('div', { class: 'note' }, 'Every word has a Global Dots sign. 👍')); return; }
  const cur = new Set((((S.blocks[S.sel] || {})._unk) || []).map(u => u.word.toLowerCase()));
  list.sort((a, b) => (cur.has(b.word.toLowerCase()) ? 1 : 0) - (cur.has(a.word.toLowerCase()) ? 1 : 0));
  list.slice(0, 6).forEach(u => {
    const it = el('div', { class: 'uitem' });
    it.append(el('div', { class: 'top' }, el('b', {}, u.word), el('span', { class: 'note' }, u.type === 'punct' ? 'symbol' : 'paragraph ' + u.blocks.map(x => x + 1).join(', ')),
      el('div', { class: 'spacer' }),
      u.type === 'word' ? el('button', { class: 'sm', title: 'This word needs no sign - leave it out', onclick: () => skipWord(u.word) }, '∅ no sign needed') : '',
      el('button', { class: 'sm', onclick: () => openAdd(u.word) }, '✎ my own sign'),
      u.type === 'word' ? el('button', { class: 'sm', title: 'Ask the Ollama language model for picture ideas', onclick: () => askVisual(u, it) }, '✨ Ollama ideas') : ''));
    if (u.type === 'word') {
      const ideas = advisor().ideas(u.word, 8), more = ideas.length > 3;
      const list3 = el('div', {}); ideas.slice(0, 3).forEach(i => list3.append(ideaRow(u.word, i))); it.append(list3);
      if (more) { const b = el('button', { class: 'sm', onclick: () => { list3.innerHTML = ''; ideas.forEach(i => list3.append(ideaRow(u.word, i))); b.remove(); } }, `show ${ideas.length - 3} more ideas`); it.append(b); }
    } else it.append(el('div', { class: 'note' }, 'Use “✎ my own sign” to choose the cell(s) for this punctuation mark.'));
    host.append(it);
  });
  if (list.length > 6) host.append(el('div', { class: 'note' }, `+ ${list.length - 6} more words (shown when you work on their paragraph)`));
}
async function useExisting(word, sim) { await addEntry(word, sim.code, shareNew()); }

/* ------------------------------------------------------------------ Ollama */
async function ollamaCheck() {
  try { const j = await API.json('/api/ollama/tags'); S.ollama.ok = true; S.ollama.models = (j.models || []).map(m => m.name); }
  catch { S.ollama.ok = false; S.ollama.models = []; }
  const st = $('#aiStatus');
  if (!S.ollama.ok) st.textContent = 'Ollama not running (optional)';
  else if (!S.settings.ollamaModel && S.ollama.models.length) { S.settings.ollamaModel = S.ollama.models[0]; st.textContent = 'Ollama ready · ' + S.settings.ollamaModel; }
  else st.textContent = S.ollama.models.length ? 'Ollama ready · ' + S.settings.ollamaModel : 'Ollama has no models: run “ollama pull llama3.2”';
}
const SYSTEM = 'You assist a braille transcriber using "Global Dots", a braille code for sign-language-based publications. Each English word or phrase has one short sign made of ASCII-braille characters, designed as a tiny picture. Be brief and practical.';
async function ollama(prompt) {
  if (!S.ollama.ok) await ollamaCheck();
  if (!S.ollama.ok || !S.settings.ollamaModel) throw new Error('Ollama is not available. Install and start Ollama, then choose a model in Settings.');
  const r = await API.post('/api/ollama/generate', { model: S.settings.ollamaModel, system: SYSTEM, prompt, stream: false, options: { temperature: 0.4, num_predict: 400 } });
  const j = await r.json(); if (j.error) throw new Error(j.error); return (j.response || '').trim();
}
function dictSample() { return [...S.dict.words.keys()].filter(k => /^[A-Z’ ]+$/.test(k)).join(', '); }
async function askRewrite() {
  const b = S.blocks[S.sel], out = $('#aiOut'); if (!b || !b.text.trim()) return;
  out.textContent = 'Asking Ollama…';
  try {
    const t = await ollama(`Dictionary of available signs:\n${dictSample()}\n\nRewrite the sentence below so that, wherever possible, it uses words from the dictionary (same meaning, simple wording, keep names and numbers). Reply with ONLY the rewritten sentence.\n\nSentence: ${b.text}`);
    out.innerHTML = ''; out.append(el('pre', {}, t), el('div', { class: 'btnrow' }, el('button', { class: 'sm primary', onclick: () => { b.text = t.replace(/\n+/g, ' '); changed(); renderBlocks(); out.textContent = 'Applied.'; } }, 'Replace paragraph text'), el('button', { class: 'sm', onclick: () => out.textContent = '' }, 'Dismiss')));
  } catch (e) { out.textContent = '⚠ ' + e.message; }
}
async function askVisual(u, host) {
  let box = $('.ai', host); if (!box) { box = el('div', { class: 'ai' }); host.append(box); } box.textContent = 'Asking Ollama for picture ideas…';
  const A = advisor(), ctx = S.blocks[u.blocks[0]] ? S.blocks[u.blocks[0]].text : '';
  await loadKb(false); const kbHits = KB.search(u.word + ' ' + ctx.slice(0, 120), 3);
  const kbText = kbHits.length ? `\nTeam knowledge about Global Dots (follow it when relevant):\n${kbHits.map(h => '- ' + h.text.replace(/\s+/g, ' ').slice(0, 450)).join('\n')}\n` : '';
  const near = similarEntries(u.word, S.dict, 4).map(s => s.key);
  const ex = [...new Set([...near, 'GO', 'COME', 'FUTURE', 'PAST', 'PREACHER', 'IMPROVE', 'DECLINE', 'PEOPLE', 'KINGDOM', 'TRUE', 'EARTH', 'HEAVEN', 'LOVE', 'BOOK', 'ASSEMBLY HALL'])].filter(k => A.code(k)).slice(0, 18);
  const prompt = `Global Dots signs are tiny pictures made of braille cells written with ASCII-braille characters. A cell has 6 dots: left column 1-2-3 (top to bottom), right column 4-5-6.\nWhat is known about this code:\n- ${A.knowledge().join('\n- ')}\n- '3' is a horizontal middle line, 'O' an arrowhead pointing right, '[' an arrowhead pointing left, 'L' a vertical bar on the left (a standing person), '=' a solid cell, '7' the lower four dots, 'G' the upper four dots.\nExisting signs: ${ex.map(k => k + ' = ' + A.code(k)).join('; ')}\n${kbText}\nThe word "${u.word}" needs a sign. Sentence: ${ctx}\nInvent 3 DIFFERENT sign codes that picture the meaning with the same visual logic (arrows, mirror images, repeated persons, combining existing signs). Use 2 to 7 characters of ASCII braille, no spaces, and never reuse an existing code.\nAnswer with exactly 3 lines, each: CODE | what the picture shows (max 12 words)`;
  try {
    const t = await ollama(prompt), found = [];
    for (const line of t.split(/\r?\n/)) {
      const m = /^\s*(?:[-*•]|\d+[.)])?\s*[`"']?(\S{2,8}?)[`"']?\s*\|\s*(.+?)\s*$/.exec(line); if (!m) continue;
      const code = m[1]; if ([...code].every(c => c !== ' ' && ABRAILLE[c]) && !S.dict.codes.has(code) && !found.some(f => f.code === code)) found.push({ code, kind: 'ollama', why: m[2], score: 0 });
    }
    box.innerHTML = '';
    if (found.length) found.forEach(f => box.append(ideaRow(u.word, f))); else box.append(el('pre', {}, t));
  } catch (e) { box.textContent = '⚠ ' + e.message; }
}

/* ----------------------------------------------------------- add symbol */
function openAdd(word = '') {
  $('#symWord').value = word; $('#symCode').value = ''; $('#symShared').checked = shareNew(); refreshSym();
  dialog('#dlgSymbol').then(async v => { if (v === 'ok') { const w = $('#symWord').value.trim(), c = $('#symCode').value.trim(); if (w && c) await addEntry(w, c, $('#symShared').checked); } });
}
function refreshSym() {
  const w = $('#symWord').value.trim(), c = $('#symCode').value.trim();
  $('#symPreview').textContent = c;
  const used = S.dict.codes.get(c); $('#symWarn').textContent = used && used !== w.toUpperCase() ? `⚠ This code is already used by ${used}.` : (S.dict.words.has(normKey(w)) ? '⚠ This word already has a sign; adding replaces it.' : '');
  const host = $('#symCands'); host.innerHTML = '';
  if (!w) return;
  advisor().ideas(w, 8).forEach(cd => host.append(el('button', { type: 'button', title: cd.why, onclick: () => { $('#symCode').value = cd.code; refreshSym(); } }, el('span', {}, cd.code), el('span', {}, cd.code), el('small', {}, cd.why))));
}

/* ----------------------------------------------------------- style form */
function renderStyleForm() {
  const st = getStyle(S.editingStyle), f = $('#styleForm'); f.innerHTML = '';
  $('#editingName').textContent = '— ' + st.name;
  const num = (label, obj, key, min = 0, max = 34) => [el('span', {}, label), el('input', { type: 'number', min, max, value: obj[key], oninput: e => { obj[key] = Math.max(min, Math.min(max, +e.target.value || 0)); styleChanged(); } })];
  const chk = (label, obj, key) => el('label', {}, el('span', { class: 'full' }, el('input', { type: 'checkbox', checked: !!obj[key], onchange: e => { obj[key] = e.target.checked; styleChanged(); } }), ' ' + label));
  const deco = (title, d) => [el('div', { class: 'sub' }, title),
    chk('Draw a line', d, 'on'),
    el('span', {}, 'Characters'), el('input', { type: 'text', class: 'mono', value: d.pattern, oninput: e => { d.pattern = e.target.value || '-'; styleChanged(); } }),
    ...num('Starts at cell', d, 'indent'), ...num('Length (0 = to edge)', d, 'width')];
  f.append(
    el('span', {}, 'Name'), el('input', { type: 'text', value: st.name, oninput: e => { st.name = e.target.value; styleChanged(true); } }),
    ...(st.pageBreak ? [el('div', { class: 'full note' }, 'Starts a new page at this point.')] : [
      ...num('1st line starts at cell', st, 'indent1'), ...num('Runover starts at cell', st, 'indent2'),
      el('span', {}, 'Alignment'), el('select', { onchange: e => { st.align = e.target.value; styleChanged(); } }, el('option', { value: 'left', selected: st.align === 'left' }, 'Left (use indents)'), el('option', { value: 'center', selected: st.align === 'center' }, 'Centered')),
      chk('Blank line before', st, 'blankBefore'), chk('Blank line after', st, 'blankAfter'),
      ...deco('Line before the text', st.lineBefore), ...deco('Line after the text', st.lineAfter),
      chk('Box style: lines only before the first and after the last of consecutive box paragraphs', st, 'box'),
      chk('Attach to the paragraph above: no blank line between (e.g. Dependent Thought)', st, 'attach'),
      chk('Keep together on one page', st, 'keepTogether'), chk('Start a new page before', st, 'pageBreakBefore'), chk('Start a new page after', st, 'pageBreakAfter')]),
    el('div', { class: 'row' },
      el('button', { class: 'sm', onclick: () => { const d = DEFAULT_STYLES.find(x => x.id === st.id); if (d) { Object.assign(st, cloneStyles([d])[0]); dedupeKeys(); styleChanged(true); renderStyleForm(); } else toast('Custom styles have no factory settings.'); } }, 'Reset'),
      el('button', { class: 'sm', onclick: () => { const c = cloneStyles([st])[0]; c.id = 'c' + Date.now().toString(36); c.name = st.name + ' copy'; c.builtin = false; c.key = ''; S.styles.push(c); S.editingStyle = c.id; styleChanged(true); renderPalette(); renderStyleForm(); renderBlocks(); } }, 'Duplicate'),
      !st.builtin ? el('button', { class: 'sm', onclick: () => { if (S.blocks.some(b => b.style === st.id)) return toast('Style is in use.'); S.styles = S.styles.filter(s => s !== st); S.editingStyle = S.styles[0].id; styleChanged(true); renderPalette(); renderStyleForm(); } }, 'Delete') : ''));
  const p = $('#pageForm'); p.innerHTML = '';
  const pchk = (label, key) => el('label', {}, el('span', { class: 'full' }, el('input', { type: 'checkbox', checked: S.page[key], onchange: e => { S.page[key] = e.target.checked; changed(); } }), ' ' + label));
  p.append(pchk('Blank line between lines (double spacing)', 'doubleSpace'), pchk('Braille page number on the last line', 'pageNumber'),
    el('span', {}, 'Cells per line'), el('input', { type: 'number', min: 10, max: 60, value: S.page.cols, oninput: e => { S.page.cols = +e.target.value || 34; changed(); } }),
    el('span', {}, 'Lines per page'), el('input', { type: 'number', min: 5, max: 60, value: S.page.rows, oninput: e => { S.page.rows = +e.target.value || 27; changed(); } }),
    el('span', {}, 'First page number'), el('input', { type: 'number', min: 1, max: 999, value: S.page.firstPageNumber, oninput: e => { S.page.firstPageNumber = +e.target.value || 1; changed(); } }));
}
function styleChanged(rebuildBlocks) { S.blocks.forEach(b => b._v = null); changed(); if (rebuildBlocks) { renderBlocks(); renderPalette(); } }

/* ---------------------------------------------------------------- dictionary */
function renderDict() {
  const q = $('#dictSearch').value.trim().toLowerCase(), host = $('#dictList'); host.innerHTML = '';
  const items = [...S.dict.words.entries()].filter(([k, c]) => !q || k.toLowerCase().includes(q) || c.toLowerCase().includes(q)).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 400);
  items.forEach(([k, c]) => { if (!c) c = '(skipped)'; const src = S.dict.sources.get(k); host.append(el('div', { class: 'e' + (src !== 'base' ? ' custom' : '') }, el('span', { class: 'w' }, k.toLowerCase()), el('span', { class: 'b' }, c.replace(/ /g, ' ')), el('span', { class: 'a' }, c.replace(/ /g, ' ')))); });
  if (!items.length) host.append(el('div', { class: 'note' }, 'No match. Use “+ Add new word / symbol”.'));
}

/* ------------------------------------------------------------------ project */
let saveTimer;
/* settings shared by all projects: once saved (button "Save these settings for all projects"), every later change is kept for every project */
let globalSig = '', globalTimer;
const settingsSig = () => JSON.stringify([S.styles, { ...S.page, firstPageNumber: 0 }]);
async function saveGlobalNow() { S.defaultStyles = cloneStyles(S.styles); S.globalPage = { ...S.page, firstPageNumber: 1 }; globalSig = settingsSig(); await API.post('/api/styles', { styles: S.defaultStyles, page: S.globalPage }); updateAllState(); }
function maybeSaveGlobal() { if (!S.linked || settingsSig() === globalSig) return; clearTimeout(globalTimer); globalTimer = setTimeout(() => saveGlobalNow().catch(() => { }), 500); }
function updateAllState() { const e = $('#allState'); if (e) e.textContent = S.linked ? '✓ Shared by all projects. Any change you make here is saved for every project.' : 'These settings belong to this project only, until you save them for all projects.'; }
function changed(typing) {
  undoCommit(typing);
  maybeSaveGlobal();
  S.dirty = true; $('#saveState').textContent = '● unsaved';
  clearTimeout(changed._t);
  const go = () => { renderPreview(); refreshFormat(); renderAssistUnknown(); alignPreview(S.sel, !!typing); };
  if (typing) changed._t = setTimeout(go, 60); else go();
  scheduleSave();
}
function refreshAll() { renderPalette(); renderStyleForm(); renderBlocks(); renderPreview(); renderAssistBlock(); renderAssistUnknown(); renderDict(); }
function scheduleSave() { clearTimeout(saveTimer); if (S.name) saveTimer = setTimeout(() => saveProject(true), 1800); }
function projectData() { return { version: 1, name: S.name, modified: new Date().toISOString(), blocks: S.blocks.map(({ id, style, text }) => ({ id, style, text })), styles: S.styles, page: S.page, projectRules: S.projectRules }; }
function sourceText() { return S.blocks.map(b => `{${getStyle(b.style).name}} ${b.text}`).join('\r\n') + '\r\n'; }
async function trainModel() {
  S.styleModel.setProject(S.name, S.blocks.map(b => ({ text: b.text, style: b.style })));
  S.wordModel.rebuild([...S.dict.words.keys()]);
  try { await API.post('/api/model', S.styleModel.toJSON()); } catch { }
}
/* ---- categories (Watchtower, Awake, MWB…): folders inside the working folder; every project is a subfolder of one ---- */
S.cat = '';
function setCat(c) { S.cat = c || ''; if (FOLDER) Local.cat = S.cat; try { localStorage.setItem('gdCat', S.cat); } catch { } const b = $('#bCat'); if (b) { b.hidden = !FOLDER; b.textContent = '📁 ' + (S.cat || 'Choose a category'); b.title = S.cat ? 'Category: ' + S.cat + '. Click to change it or create another.' : 'Choose or create a category (for example Watchtower)'; b.classList.toggle('need', !S.cat); } }
const catQ = (first) => FOLDER && S.cat ? (first ? '?' : '&') + 'cat=' + encodeURIComponent(S.cat) : '';
async function listCats() { try { return await API.json('/api/categories'); } catch (e) { message('Could not read the folder', e.message); return []; } }
async function chooseCategory(why) {   // returns the chosen category name, or '' if the window was closed
  let picked = '';
  const host = $('#catList'), note = $('#catNote'); note.textContent = why || 'Open a category to work in it. Every project you save becomes its own folder inside the category.';
  const pick = c => { picked = c; $('#dlgCat').close('ok'); };
  const draw = async () => {
    const cats = await listCats(); host.innerHTML = '';
    if (!cats.length) host.append(el('div', { class: 'note' }, 'No categories yet. Type a name below (for example Watchtower) and press Add.'));
    cats.forEach(c => host.append(el('div', { class: 'li' + (c === S.cat ? ' on' : ''), tabindex: 0, role: 'button', onclick: () => pick(c), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(c); } } }, el('b', {}, '📁 ' + c), c === S.cat ? el('small', {}, 'current') : '')));
  };
  const add = async () => {
    const n = $('#catInput').value.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, ''); if (!n) return;
    try { await API.post('/api/categories?name=' + encodeURIComponent(n), {}); pick(n); } catch (e) { $('#catMsg').textContent = e.message; }
  };
  $('#catAdd').onclick = add; $('#catInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  $('#catInput').value = ''; $('#catMsg').textContent = ''; await draw();
  await dialog('#dlgCat'); return picked;
}
async function switchCategory(c) {   // the project that is open is saved in its own category first, then a new empty project starts in the new one
  if (!c || c === S.cat) return;
  if (S.dirty && S.name && !(await saveProject(true))) return;
  if (S.dirty && !S.name && S.blocks.some(b => b.text.trim()) && (await message('Discard changes?', 'The current project has no name and has unsaved changes.', [['Cancel', 'cancel'], ['Discard', 'ok', true]])) !== 'ok') return;
  S.dirty = false; setCat(c); await newProject(); toast('Category: ' + c);
}
async function ensureCategory() {
  if (!FOLDER || S.cat) return true;
  const c = await chooseCategory('Choose the category where this project will be saved (or create one).'); if (!c) return false; setCat(c); return true;
}
async function ensureName() {
  if (!(await ensureCategory())) return false;
  if (S.name) return true;
  $('#nameInput').value = ''; const v = await dialog('#dlgName'); const n = $('#nameInput').value.trim();
  if (v !== 'ok' || !n) return false; setName(n); return true;
}
function setName(n) { S.name = n.replace(/[\\/:*?"<>|]/g, '_').trim(); $('#projName').textContent = S.name || 'Untitled project'; document.title = (S.name ? S.name + ' – ' : '') + 'Global Dots Editor'; }
async function saveProject(quiet) {
  if (!(await ensureName())) return false;
  try { const body = projectData(); if (FOLDER) { relayout(); body._brl = buildBrl(S.layout, S.page); }   // the .brl is saved together with the project
    await API.post('/api/project?name=' + encodeURIComponent(S.name) + catQ(), body); try { await trainModel(); } catch { } S.dirty = false; S.saveWarned = false; $('#saveState').textContent = '✓ saved ' + new Date().toLocaleTimeString(); if (!quiet) toast('Project saved'); return true; }
  catch (e) { return saveFailed(e, quiet); }
}
async function saveFailed(e, quiet) {
  $('#saveState').textContent = '⚠ not saved';
  if (quiet) { if (!S.saveWarned) { S.saveWarned = true; toast('⚠ Could not save automatically - click Save to see why'); } return false; }   // automatic saves never interrupt your typing
  if (!FOLDER) { message('Could not save', e.message); return false; }
  const r = await message('Could not save in your folder', e.message, [['Close', 'close'], ['Allow access again', 'allow'], ['Choose another folder…', 'pick', true]]);
  if (r === 'allow') { if (await Local.regrant()) return saveProject(false); return saveFailed(new Error('The permission was not given.')); }
  if (r === 'pick') { let h; try { h = await showDirectoryPicker({ id: 'gd-shared', mode: 'readwrite' }); } catch (x) { if (x.name !== 'AbortError') message('Could not open the folder', x.message); return false; }
    await Local.use(h); await Local.kvSet('root', h); S.settings.machine = h.name; renderGeneral(); return saveProject(false); }   // the project stays open and is saved in the new folder
  return false;
}
async function newProject() {
  if (S.dirty && S.name && !(await saveProject(true))) return;
  if (S.dirty && !S.name && !(await message('Discard changes?', 'The current project has no name and has unsaved changes.', [['Cancel', 'cancel'], ['Discard', 'ok', true]]) === 'ok')) return;
  S.name = ''; S.blocks = [newBlock('title'), newBlock('paragraph')]; S.styles = (S.defaultStyles ? cloneStyles(S.defaultStyles) : cloneStyles(DEFAULT_STYLES)); migrateStyles(S.styles); S.page = { ...DEFAULT_PAGE, ...(S.linked && S.globalPage ? S.globalPage : {}), firstPageNumber: 1 }; S.projectRules = ''; S.sel = 0; S.editingStyle = 'main'; S.dirty = false;
  setName(''); $('#saveState').textContent = ''; rebuildDict(); refreshAll(); focusBlock(0); undoReset();
}
async function openProject() {
  const sel = $('#openCat'), row = $('#openCatRow'); let cats = [];
  if (FOLDER) { cats = await listCats(); if (!cats.length) { if (!(await ensureCategory())) return; cats = await listCats(); } row.hidden = false; sel.innerHTML = ''; cats.forEach(c => sel.append(el('option', { value: c, selected: c === (S.cat || cats[0]) }, c))); } else row.hidden = true;
  const draw = async () => {
    const cat = FOLDER ? sel.value : ''; let list = []; try { list = await API.json('/api/projects' + (FOLDER ? '?cat=' + encodeURIComponent(cat) : '')); } catch (e) { return message('Error', e.message); }
    const host = $('#openList'); host.innerHTML = ''; list.sort((a, b) => b.modified.localeCompare(a.modified));
    if (!list.length) host.append(el('div', { class: 'note' }, FOLDER ? 'No projects in “' + cat + '” yet. Close this window and write something, then Save.' : 'No saved projects yet.'));
    list.forEach(p => host.append(el('div', { class: 'li', tabindex: 0, role: 'button', onclick: async () => { $('#dlgOpen').close('cancel'); await loadProject(p.name, cat); }, onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.click(); } } }, el('b', {}, p.name), p.hasBrl ? '✓ .brl' : '', el('small', {}, new Date(p.modified).toLocaleString()))));
  };
  sel.onchange = draw; await draw(); dialog('#dlgOpen');
}
async function loadProject(name, cat) {
  if (S.dirty && S.name) await saveProject(true);
  try {
    const j = await API.json('/api/project?name=' + encodeURIComponent(name) + (FOLDER && cat ? '&cat=' + encodeURIComponent(cat) : catQ()));
    if (FOLDER && cat) setCat(cat);
    S.blocks = j.blocks.map(b => ({ id: S.nextId++, style: b.style, text: b.text })); if (!S.blocks.length) S.blocks = [newBlock()];
    S.styles = S.linked && S.defaultStyles ? cloneStyles(S.defaultStyles) : (j.styles && j.styles.length ? j.styles : cloneStyles(DEFAULT_STYLES));
    DEFAULT_STYLES.forEach(d => { if (!S.styles.some(s => s.id === d.id)) S.styles.push(cloneStyles([d])[0]); }); migrateStyles(S.styles);
    S.page = { ...DEFAULT_PAGE, ...(S.linked && S.globalPage ? S.globalPage : (j.page || {})), firstPageNumber: (j.page || {}).firstPageNumber || 1 }; S.projectRules = j.projectRules || ''; S.sel = 0; S.dirty = false;
    setName(name); $('#saveState').textContent = '✓ opened'; rebuildDict(); S.editingStyle = S.blocks[0].style; refreshAll(); undoReset(); toast('Opened ' + name);
  } catch (e) { message('Could not open', e.message); }
}
function importText() {
  const inp = el('input', { type: 'file', multiple: true, accept: '.docx,.txt,.text,.md', onchange: async () => {
    const byName = Object.fromEntries(S.styles.map(s => [s.name.toLowerCase(), s.id])), nb = []; let failed = 0;
    for (const f of inp.files) {
      try {
        const buf = await f.arrayBuffer(), ext = (/\.([^.]+)$/.exec(f.name) || [, ''])[1].toLowerCase();
        if (ext === 'docx' || ext === 'docm' || ext === 'dotx') {
          // Word: the Title and Heading styles of the document become Title / Subheading; everything else is a New Paragraph
          (await readDocx(buf)).forEach(p => nb.push(newBlock(p.kind === 'title' ? 'title' : p.kind === 'heading' ? 'subheading' : 'paragraph', p.text)));
        } else if (ext === 'doc' || ext === 'rtf' || ext === 'odt' || ext === 'pdf') {
          throw new Error(ext === 'pdf' ? 'PDF files cannot be imported. Copy the text from the PDF and paste it into the editor, or save the original as .docx.'
            : 'Files of type .' + ext + ' cannot be read. Open it in Word and use File > Save As > “Word Document (.docx)”, then import that file.');
        } else {
          // text file: "{Style} text" lines keep their style; any other line is a New Paragraph
          decodeText(buf).split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(l => { const m = /^\{([^}]+)\}\s*(.*)$/.exec(l); nb.push(m && byName[m[1].toLowerCase()] ? newBlock(byName[m[1].toLowerCase()], m[2]) : newBlock('paragraph', m ? m[2] : l)); });
        }
      } catch (e) { failed++; await message('Could not import ' + f.name, e.message); }
    }
    if (!nb.length) return;
    if (!S.name && S.blocks.length === 2 && !S.blocks.some(b => b.text)) S.blocks = []; S.blocks.push(...nb); S.sel = 0; changed(); renderBlocks(); toast(`Imported ${nb.length} paragraph${nb.length > 1 ? 's' : ''}`);
  } }); inp.click();
}
async function exportBrl() {
  if (!(await ensureName())) return;
  relayout(); const unk = allUnknown();
  if (unk.length) { const r = await message('Words without a sign', `These words are not in the dictionary and will be LEFT OUT of the .brl (nothing is written for them):\n\n${unk.map(u => '• ' + u.word).join('\n')}\n\nExport anyway?`, [['Go back', 'cancel'], ['Export anyway', 'ok', true]]); if (r !== 'ok') return; }
  const brl = buildBrl(S.layout, S.page);
  try {
    await saveProject(true);
    const r = await (await API.post('/api/export?name=' + encodeURIComponent(S.name) + catQ(), { brl, source: sourceText() })).json();
    const remote = S.settings.shared && !S.settings.isLocal, info = `Saved in:\n${r.folder}\n\n• ${S.name}.brl  (${S.layout.pages.length} page${S.layout.pages.length > 1 ? 's' : ''}, ready for the embosser)\n• ${S.name}.txt  (source document)\n• ${S.name}.json  (to keep editing later)`;
    const a = remote ? await message('Project finished', info + '\n\nYou can also download the files to your own PC.', [['Close', 'close'], ['Download .txt', 'txt'], ['Download .brl', 'brl', true]])
      : await message('Project finished', info, [['Close', 'close'], ['Open folder', 'open', true]]);
    if (a === 'open') API.post('/api/open-folder?name=' + encodeURIComponent(S.name), {});
    if ((a === 'brl' || a === 'txt') && FOLDER) Local.download(S.name, a).catch(e => message('Download failed', e.message));
    else if (a === 'brl' || a === 'txt') location.href = `/api/download?kind=${a}&name=${encodeURIComponent(S.name)}&u=${encodeURIComponent(GD_USER)}`;
  } catch (e) { message('Export failed', e.message); }
}

/* ----------------------------------------------------------------- settings */
async function openSettings() {
  const s = await API.json('/api/settings'); S.settings = { ...S.settings, ...s }; await ollamaCheck();
  $('#setDir').value = s.projectsDir; $('#setUrl').value = s.ollamaUrl; $('#setRules').value = ''; $('#setStyleDefault').checked = false;
  const m = $('#setModel'); m.innerHTML = ''; if (!S.ollama.models.length) m.append(el('option', { value: '' }, '(no models found)'));
  S.ollama.models.forEach(n => m.append(el('option', { value: n, selected: n === S.settings.ollamaModel }, n)));
  $('#setOllama').textContent = S.ollama.ok ? 'Ollama is running.' : 'Ollama is not running (the built-in offline AI still works).';
  const lock = S.settings.shared && !S.settings.isLocal && !S.settings.folderMode;   // team server: server settings are changed on the server PC only
  ['#setDir', '#setUrl', '#setModel'].forEach(s => $(s).disabled = lock); if (S.settings.folderMode) $('#setDir').disabled = true;
  $('#setOllama').textContent += (S.settings.folderMode ? `  Shared folder: ${S.settings.machine}. Your projects: ${S.settings.userFolder}. (Ollama here means the one on YOUR PC.)` : S.settings.shared ? `  Team server: ${S.settings.machine}. Your projects: ${S.settings.userFolder}` : '') + (lock ? '  (Folder and Ollama settings are changed on the server PC.)' : '');
  const v = await dialog('#dlgSettings'); if (v !== 'ok') return;
  if (!lock) { await API.post('/api/settings', { projectsDir: S.settings.folderMode ? undefined : $('#setDir').value, ollamaUrl: $('#setUrl').value, ollamaModel: $('#setModel').value }); S.settings.ollamaModel = $('#setModel').value; S.settings.projectsDir = $('#setDir').value; }
  const f = $('#setRules').files[0]; if (f) { S.baseRules = await f.text(); await API.post('/api/rules', S.baseRules); rebuildDict(); refreshAll(); toast('Dictionary replaced'); }
  if ($('#setStyleDefault').checked) { S.linked = true; await saveGlobalNow(); toast('Settings saved for all projects'); }
  ollamaCheck();
}

/* ------------------------------------------------------------ team: user name */
async function askUser() {
  $('#userInput').value = GD_USER; await dialog('#dlgUser');
  const n = $('#userInput').value.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '');
  if (n) { GD_USER = n; try { localStorage.setItem('gdUser', n); } catch { } }
}
function showUser(name) { const b = $('#userTag'); b.hidden = false; b.textContent = '👤 ' + (name || GD_USER); b.style.display = ''; }
$('#userTag').onclick = async () => {
  if (!S.settings.shared) return;
  if (S.dirty && S.name) await saveProject(true);
  const old = GD_USER; await askUser(); if (GD_USER === old) return;
  showUser(); await newProject(); toast('Switched to ' + GD_USER);
};
/* pick up signs that colleagues added to the shared dictionary */
async function refreshShared() {
  try {
    const t = await API.text('/api/custom'); if (t === S.sharedRules) return;
    S.sharedRules = t; rebuildDict(); refreshAll(); setStatus('Shared dictionary updated by a colleague');
  } catch { }
}
window.addEventListener('focus', refreshShared); setInterval(refreshShared, 60000);

/* ------------------------------------------------------------ knowledge base + Ask */
let kbStamp = 0;
async function loadKb(force) {
  if (!force && KB.loaded && Date.now() - kbStamp < 30000) return;
  try { await KB.load(); kbStamp = Date.now(); } catch { }
}
const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
async function renderKb(reload) {
  if (reload) await loadKb(true); else await loadKb(false);
  const host = $('#kbList'); host.innerHTML = ''; $('#kbCount').textContent = KB.docs.length;
  if (!KB.docs.length) host.append(el('div', { class: 'note' }, 'No documents yet. Add the Global Dots rules, examples and guidelines the AI should know.'));
  KB.docs.forEach(d => {
    const pre = el('pre', { hidden: true }, d.text.length > 20000 ? d.text.slice(0, 20000) + '\n…' : d.text);
    host.append(el('div', { class: 'kbdoc' }, el('b', {}, d.name), el('small', {}, `${fmtSize(d.size)} · ${new Date(d.modified).toLocaleDateString()}`),
      el('button', { class: 'sm', onclick: () => { pre.hidden = !pre.hidden; } }, 'View'),
      el('button', { class: 'sm', onclick: async () => { if (await message('Delete document?', `“${d.name}” will be removed from the team knowledge.\n(A copy is kept in data\\knowledge\\_deleted on the server.)`, [['Cancel', 'cancel'], ['Delete', 'ok', true]]) === 'ok') { await API.post('/api/knowledge/delete?name=' + encodeURIComponent(d.name), {}); renderKb(true); } } }, '✕'), pre));
  });
}
async function kbUpload(name, body) { await API.req('/api/knowledge/upload?name=' + encodeURIComponent(name), { method: 'POST', headers: { 'X-GD-Client': '1' }, body }); }
$('#bKbFile').onclick = () => {
  const inp = el('input', { type: 'file', multiple: true, accept: '.txt,.md,.csv,.json,.docx', onchange: async () => {
    let n = 0; for (const f of inp.files) { try { await kbUpload(f.name, f); n++; } catch (e) { await message('Could not add ' + f.name, e.message); } }
    if (n) { toast(`${n} document${n > 1 ? 's' : ''} added to the knowledge`); renderKb(true); }
  } }); inp.click();
};
$('#bKbNote').onclick = async () => {
  $('#noteTitle').value = ''; $('#noteText').value = ''; const v = await dialog('#dlgNote');
  const t = $('#noteTitle').value.trim().replace(/[\\/:*?"<>|]/g, '_'), x = $('#noteText').value.trim(); if (v !== 'ok' || !t || !x) return;
  try { await kbUpload(t + '.txt', new Blob([x], { type: 'text/plain;charset=utf-8' })); toast('Note added'); renderKb(true); } catch (e) { message('Could not save', e.message); }
};
async function askKb() {
  const qv = $('#askQ').value.trim(); if (!qv) return;
  const out = $('#askOut'), st = $('#askState'); out.innerHTML = ''; st.textContent = 'Searching…';
  await loadKb(true);
  const hits = KB.search(qv, 5), dh = KB.dictHits(qv, S.dict);
  if (dh.length) out.append(el('div', { class: 'item' }, el('b', {}, 'In the dictionary'), ...dh.map(d => el('div', {}, el('span', { class: 'code' }, d.code), ' ', el('span', { class: 'ascii' }, d.code), '  ', d.word))));
  const ans = el('div', { class: 'item kbans', hidden: true }); out.append(ans);
  if (!hits.length && !dh.length) out.append(el('div', { class: 'note' }, KB.docs.length ? 'Nothing found in the knowledge. Try other words.' : 'The knowledge is empty. Add documents below first.'));
  hits.forEach((h, i) => out.append(el('div', { class: 'item' }, el('small', {}, `[${i + 1}] ${h.doc}`), el('div', { class: 'kbtext' }, KB.mark(h.text, h.qt)))));
  st.textContent = hits.length ? `${hits.length} passage${hits.length > 1 ? 's' : ''} found` : '';
  if (hits.length && S.ollama.ok && S.settings.ollamaModel) {
    ans.hidden = false; ans.textContent = 'Asking Ollama to write an answer from these passages…'; st.textContent += ' · asking Ollama…';
    try { const t = await ollama(KB.prompt(qv, hits, dh)); ans.innerHTML = ''; ans.append(el('b', {}, '💡 Answer (from the sources below)'), el('pre', {}, t)); st.textContent = `${hits.length} passages · answer by Ollama`; }
    catch (e) { ans.textContent = '⚠ ' + e.message; st.textContent = ''; }
  } else if (hits.length) { st.textContent += ' · start Ollama to get a written answer'; }
}
$('#bAsk').onclick = askKb;
$('#askQ').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) { e.preventDefault(); askKb(); } });

/* shared folder without a dictionary yet: let the user copy their rules.txt into it */
async function offerRulesImport() {
  const r = await message('No dictionary in this folder', `The folder “${S.settings.machine}” has no data\\rules.txt, so no word has a Global Dots sign yet.\n\nChoose your rules.txt file now. It is copied into the shared folder for the whole team.`, [['Later', 'cancel'], ['Choose rules.txt…', 'ok', true]]);
  if (r !== 'ok') return;
  const inp = el('input', { type: 'file', accept: '.txt', onchange: async () => {
    const f = inp.files[0]; if (!f) return;
    try { S.baseRules = await f.text(); await API.post('/api/rules', S.baseRules); rebuildDict(); refreshAll(); setStatus(`Dictionary loaded: ${S.dict.words.size} words/signs`); toast('Dictionary saved in the shared folder'); }
    catch (e) { message('Could not save the dictionary', e.message); }
  } }); inp.click();
}

/* ------------------------------------------------------- dictionary + braille font */
/* The base dictionary is the SAME rules.txt as the global-dots project, read from GitHub every time the editor starts.
   The copy in the shared folder (data/rules.txt) is refreshed from it and is only the offline fallback. */
const RULES_URL = 'https://raw.githubusercontent.com/a11yjwtools/global-dots/main/Source/rules.txt';
async function syncRules() {
  try {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 8000);
    const r = await fetch(RULES_URL, { cache: 'no-cache', signal: c.signal }); clearTimeout(t);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text(); if (parseRules(text).length < 50) throw new Error('unexpected content');
    S.rulesSource = 'global-dots repository';
    if (text !== S.baseRules) { S.baseRules = text; try { await API.post('/api/rules', text); } catch { } }   // keep the offline copy current
  } catch (e) { S.rulesSource = S.baseRules.trim() ? 'saved copy - the global-dots repository could not be reached' : 'none'; }
}

/* MEPS Braille font: app/fonts/MEPSBraille.ttf (server / launcher), or data/MEPSBraille.ttf in the shared folder (web link).
   If neither exists the preview shows a button to choose the file once; it is then stored in the shared folder for the team. */
const FONT_URL = 'fonts/MEPSBraille.ttf';
const isFontData = buf => { if (!buf || buf.byteLength < 1000) return false; const m = new DataView(buf).getUint32(0); return m === 0x00010000 || m === 0x74727565 || m === 0x4F54544F; };
async function addFont(buf) { const ff = new FontFace('MEPSBraille', buf); await ff.load(); document.fonts.add(ff); S.fontOk = true; S.fontBuf = buf; pvSend({ t: 'font', buf }); }
async function ensureFont() {
  if (FOLDER && Local.fontOk) { S.fontOk = true; S.fontBuf = Local.fontBuf; }
  if (!S.fontOk) {
    try {
      const r = await fetch(FONT_URL); const buf = r.ok ? await r.arrayBuffer() : null;
      if (isFontData(buf)) { await addFont(buf); if (FOLDER && !(await Local.getFile('data/MEPSBraille.ttf'))) await Local.write('data/MEPSBraille.ttf', new Blob([buf])); }
    } catch { }
  }
  $('#fontNotice').hidden = !!S.fontOk;
}
$('#bFont').onclick = () => {
  const inp = el('input', { type: 'file', accept: '.ttf,.otf', onchange: async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const buf = await f.arrayBuffer(); if (!isFontData(buf)) throw new Error('This is not a font file.');
      await addFont(buf); if (FOLDER) await Local.write('data/MEPSBraille.ttf', new Blob([buf]));
      $('#fontNotice').hidden = true; renderedPages = []; renderPreview(); renderDict();
      toast(FOLDER ? 'Braille font installed in the shared folder' : 'Braille font loaded (copy it to app\\fonts\\MEPSBraille.ttf to keep it)');
    } catch (e) { message('Could not load the font', e.message); }
  } }); inp.click();
};

/* --------------------------------------------------------------------- boot */
async function boot() {
  try {
    const [rules, custom, styles, model, settings] = await Promise.all([API.text('/api/rules'), API.text('/api/custom'), API.json('/api/styles'), API.json('/api/model'), API.json('/api/settings')]);
    S.baseRules = rules; S.sharedRules = custom; S.settings = settings; if (styles) { const arr = Array.isArray(styles) ? styles : styles.styles; if (arr && arr.length) { S.defaultStyles = arr; S.linked = true; S.globalPage = Array.isArray(styles) ? null : styles.page; } }
    S.styleModel = new StyleModel(model || {});
  } catch (e) { setStatus('Could not load data: ' + e.message); showOffline(e); return; }
  await syncRules();
  if (S.settings.shared && !FOLDER) { while (!GD_USER) await askUser(); showUser(); } else if (FOLDER) { /* no user name: the categories are the structure */ } else if (S.settings.perUser === 'true') showUser(S.settings.user);
  S.styles = S.defaultStyles ? cloneStyles(S.defaultStyles) : cloneStyles(DEFAULT_STYLES);
  DEFAULT_STYLES.forEach(d => { if (!S.styles.some(s => s.id === d.id)) S.styles.push(cloneStyles([d])[0]); }); migrateStyles(S.styles);
  if (S.linked && S.globalPage) S.page = { ...DEFAULT_PAGE, ...S.globalPage, firstPageNumber: 1 };
  globalSig = settingsSig(); updateAllState();
  S.blocks = [newBlock('title'), newBlock('paragraph')];
  rebuildDict(); refreshAll(); focusBlock(0); undoReset();
  const n = [...S.dict.words.keys()].length; setStatus(`Dictionary loaded: ${n} words/signs (${S.rulesSource})` + (FOLDER ? ` · folder: ${S.settings.machine}` : ''));
  if (FOLDER && !S.baseRules.trim()) offerRulesImport();
  if (FOLDER) {   // go back to the category you used last; the first time (or if it was removed) ask for one
    let last = ''; try { last = localStorage.getItem('gdCat') || ''; } catch { }
    const cats = await listCats(); setCat(cats.includes(last) ? last : '');
    if (!S.cat) chooseCategory(cats.length ? 'Choose the category you want to work in.' : 'Create your first category (for example Watchtower, Awake, MWB). Each category is a folder inside your working folder.').then(c => { if (c) setCat(c); });
  }
  ensureFont(); renderGeneral(); PV.armed = true;
  ollamaCheck();
}

/* ---- Options window: Styles & page | Dictionary | Ask / Knowledge | project & program actions ---- */
function showOpt(name) {
  S.opt = name;
  $$('#optNav button').forEach(x => { const on = x.dataset.opt === name; x.classList.toggle('on', on); x.setAttribute('aria-current', on ? 'page' : 'false'); });
  $$('#optBody .tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + name));
  if (name === 'general') renderGeneral();
  if (name === 'styles') { renderPalette(); renderStyleForm(); }
  if (name === 'dict') renderDict();
  if (name === 'ask') renderKb(true);
}
function openOptions(name) { showOpt(name || S.opt || 'general'); const d = $('#dlgOptions'); if (!d.open) d.showModal(); }
function renderTheme() { $$('#themeSeg button').forEach(b => { const on = b.dataset.t === gdTheme.get(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.onclick = () => { gdTheme.set(b.dataset.t); renderTheme(); }; }); }
function renderGeneral() {
  renderTheme();
  const s = S.settings || {}, f = $('#optFolder'); f.textContent = '';
  if (FOLDER) f.append(el('div', {}, 'Working folder: ', el('b', {}, s.machine || '')), el('div', { class: 'note' }, 'Categories are the folders inside it. Current category: ' + (S.cat || '(none chosen)')));
  else f.append(el('div', {}, 'Projects folder: ', el('b', {}, s.projectsDir || '')), el('div', { class: 'note' }, 'On the program PC this folder is changed in Settings.'));
  $('#bChangeFolder').hidden = !FOLDER;
}
$('#bOptions').onclick = () => openOptions();
$('#optClose').onclick = () => $('#dlgOptions').close();
$('#dlgOptions').addEventListener('close', () => { if (S.blocks && S.blocks.length) focusBlock(S.sel); });
$$('#optNav button').forEach(b => { b.onclick = () => showOpt(b.dataset.opt); });
$('#optNav').addEventListener('keydown', e => {   // up / down arrows move between the sections
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; e.preventDefault();
  const t = $$('#optNav button'); let i = t.findIndex(x => x.dataset.opt === S.opt); i = (i + (e.key === 'ArrowDown' ? 1 : -1) + t.length) % t.length;
  showOpt(t[i].dataset.opt); t[i].focus();
});

/* ---- AI suggestions panel (next to the text) ---- */
function setAI(on, render = true) {
  $('#cols').classList.toggle('ai-open', on); $('#bAI').classList.toggle('on', on); $('#bAI').setAttribute('aria-expanded', on);
  try { localStorage.setItem('gdAI', on ? '1' : '0'); } catch { }
  if (on && render) { ollamaCheck(); renderAssistBlock(); renderAssistUnknown(); }
  $$('#blocks textarea').forEach(autosize);
}
$('#bAI').onclick = () => setAI(!$('#cols').classList.contains('ai-open'));
$('#bAIClose').onclick = () => { setAI(false); focusBlock(S.sel); };
try { setAI(localStorage.getItem('gdAI') === '1', false); } catch { }

/* ---- preview: its own window (second screen) is THE preview; kept in sync over a BroadcastChannel ---- */
const PV = { win: null, ch: null, q: 0, tried: false, armed: false };
const pvActive = () => !!(PV.win && !PV.win.closed);
function pvSend(m) { if (PV.ch && pvActive()) try { PV.ch.postMessage(m); } catch { } }
/* words that are not in the dictionary write nothing, so the Braille window marks them with a red X:
   on the line where they would be, and in a list at the top (which also covers paragraphs with no braille at all) */
let xmap = new Map();
function unkList() {
  xmap = new Map(); const list = [];
  S.blocks.forEach((b, i) => {
    if (!b._bad || !b._bad.length || getStyle(b.style).pageBreak) return;
    const rows = []; S.layout.pages.forEach((pg, pi) => pg.rows.forEach((r, ri) => { if (r.ib === i && r.t === 'text') rows.push({ pi, ri, r }); }));
    b._bad.forEach(k => {
      const word = b.text.slice(k.s, k.e).trim(); if (!word) return;
      list.push({ b: i, pos: k.s, word });
      if (!rows.length) return;
      let t = rows[0]; for (const q of rows) if (q.r.ss !== undefined && q.r.ss <= k.s) t = q;
      const key = t.pi + ':' + t.ri; if (!xmap.has(key)) xmap.set(key, []); xmap.get(key).push(word);
    });
  });
  return list;
}
function pvPush() {   // the whole layout is small, so the window always gets the complete current state
  if (!PV.ch || !pvActive() || PV.q) return;
  PV.q = requestAnimationFrame(() => {
    PV.q = 0; if (!S.layout) return;
    pvSend({ t: 'state', name: S.name, sel: S.sel, cur: curFor(S.sel), page: { cols: S.page.cols, rows: S.page.rows, firstPageNumber: S.page.firstPageNumber },
      unk: unkList(), pages: S.layout.pages.map((pg, pi) => pg.rows.map((r, ri) => { const o = { text: r.text, b: r.b, pn: !!r.pn }; const x = (xmap.get(pi + ':' + ri)); if (x) o.x = x; return o; })) });
  });
}
function pvState() {
  const on = pvActive(), b = $('#bPreviewChip'); b.classList.toggle('on', on);
  b.textContent = on ? 'Preview window' : 'Preview window closed - click to open (Alt+P)';
  b.setAttribute('aria-label', on ? 'Preview window is open. Press to bring it to the front.' : 'Preview window is closed. Press to open it.');
}
function pvClosed() { PV.win = null; pvState(); setStatus('The preview window was closed. Click “Preview window” at the bottom right (or press Alt+P) to open it again.'); }
function pvOpen(auto) {
  if (pvActive()) { try { PV.win.focus(); } catch { } return true; }
  PV.tried = true;
  if (!PV.ch) { message('Not supported', 'This browser cannot open a synchronized preview window. Please use Microsoft Edge or Google Chrome.'); return false; }
  let f = {}; try { f = JSON.parse(localStorage.getItem('gdPopBounds') || '{}'); } catch { }
  const feat = `popup=yes,width=${f.w > 300 ? f.w : 900},height=${f.h > 300 ? f.h : 900}` + (Number.isFinite(f.x) && Number.isFinite(f.y) ? `,left=${f.x},top=${f.y}` : '');
  PV.win = window.open('preview.html?v=20261217c', 'gdPreview', feat);
  if (!PV.win && auto === true) { pvState(); setStatus('The preview window was blocked by the browser. Allow pop-ups for this site, then press Alt+P.'); return false; }
  if (!PV.win) { pvState(); message('The preview window was blocked', 'Your browser blocked the pop-up window. Allow pop-ups for this site (icon at the right end of the address bar), then press Alt+P or click “Preview window” at the bottom right.'); return false; }
  pvState(); setTimeout(() => { try { window.focus(); } catch { } }, 250);   // give the keyboard back to the text
  return true;
}
try { if (typeof BroadcastChannel !== 'undefined') {
  PV.ch = new BroadcastChannel('gd-preview');
  PV.ch.onmessage = e => {
    const m = e.data || {};
    if (m.t === 'hello' && pvActive()) { if (S.fontBuf) pvSend({ t: 'font', buf: S.fontBuf }); if (S.layout) { PV.q = 0; pvPush(); } }
    else if (m.t === 'select' && S.blocks[m.b]) {
      let pos = typeof m.pos === 'number' ? m.pos : undefined; if (pos === undefined) try { const r = S.layout.pages[m.pg].rows[m.row]; if (r && r.ib === m.b && r.t === 'text') { const ws = r.w || []; let w = ws.find(w => m.col >= w.a && m.col < w.b); if (!w && ws.length) w = ws.reduce((x, y) => Math.abs(y.a - m.col) < Math.abs(x.a - m.col) ? y : x); pos = w ? w.s : r.ss; } } catch { }
      selectBlock(m.b); focusBlock(m.b, pos); pvCaret(true);
    }
    else if (m.t === 'bye') setTimeout(() => { if (!pvActive()) pvClosed(); }, 300);
  };
} } catch { PV.ch = null; }
setInterval(() => { if (PV.win && PV.win.closed) pvClosed(); }, 1000);
window.addEventListener('pagehide', () => { if (pvActive()) try { PV.win.close(); } catch { } });
$('#bPreviewChip').onclick = () => pvOpen(); $('#bPreviewOpen').onclick = () => { $('#dlgOptions').close(); pvOpen(); };
/* the first click after the editor has started opens the preview window (browsers only allow a window to open after a click) */
document.addEventListener('click', e => { if (PV.armed && !PV.tried && !pvActive() && e.target.closest && e.target.closest('#blocks, #ribbon')) pvOpen(true); }, true);
pvState();

/* ---- text size in the editor (the page grows and shrinks with it) ---- */
(function () {
  try { S.efs = +localStorage.getItem('gdEfs2') || 16; } catch { S.efs = 16; }
  const setFs = n => { S.efs = Math.max(11, Math.min(34, n)); $('#blocks').style.setProperty('--efs', S.efs + 'px'); try { localStorage.setItem('gdEfs2', String(S.efs)); } catch { } $$('#blocks textarea').forEach(autosize); requestAnimationFrame(() => { $$('#blocks .ln.text .t').forEach(t => t.style.fontSize = ''); fitLines($$('#blocks .ln.text')); }); };
  $('#eIn').onclick = () => setFs(S.efs + 1); $('#eOut').onclick = () => setFs(S.efs - 1); setFs(S.efs);
})();

/* ---- change the working folder (folder mode only) ---- */
$('#bChangeFolder').onclick = async () => {
  if (!window.showDirectoryPicker) return;
  if (S.dirty) {
    if (S.name) { if (!(await saveProject(true))) return; }
    else if ((await message('Unsaved work', 'The current project has no name and has unsaved changes. They will be lost when you change the folder.', [['Cancel', 'cancel'], ['Change folder', 'ok', true]])) !== 'ok') return;
  }
  let h; try { h = await showDirectoryPicker({ id: 'gd-shared', mode: 'readwrite' }); } catch (e) { if (e.name !== 'AbortError') message('Could not open the folder', e.message); return; }
  await Local.kvSet('root', h); S.dirty = false; location.reload();
};

$('#bSaveAll').onclick = async () => { S.linked = true; try { await saveGlobalNow(); toast('Settings saved for all projects'); } catch (e) { message('Could not save', e.message); } };
$('#bCat').onclick = async () => { const c = await chooseCategory(); if (c) await switchCategory(c); };
$('#bNew').onclick = async () => { if (FOLDER && !S.cat) { const c = await chooseCategory(); if (c) await switchCategory(c); return; } newProject(); }; $('#bOpen').onclick = openProject; $('#bSave').onclick = () => saveProject(false);
$('#bImport').onclick = importText; $('#bExport').onclick = exportBrl; $('#bSettings').onclick = openSettings;
$('#bExit').onclick = async () => { if (S.dirty && S.name) await saveProject(true);
  if (S.settings.shared) { document.body.innerHTML = '<p style="padding:30px;font:16px system-ui">Your work is saved. You can close this tab. (The team server keeps running for everybody else.)</p>'; return; }
  try { await API.post('/api/quit', {}); } catch { } document.body.innerHTML = '<p style="padding:30px;font:16px system-ui">Global Dots Editor has stopped. You can close this tab.</p>'; };
['bImport', 'bExport', 'bSettings', 'bExit'].forEach(id => { const f = $('#' + id).onclick; $('#' + id).onclick = e => { $('#dlgOptions').close(); return f.call(e.currentTarget, e); }; });
$('#projName').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } });
$('#projName').onclick = async () => { $('#nameInput').value = S.name; const v = await dialog('#dlgName'); const n = $('#nameInput').value.trim(); if (v === 'ok' && n) { setName(n); changed(); saveProject(true); } };
$('#bAddSymbol').onclick = () => openAdd('');
$('#dictSearch').oninput = renderDict;
$('#symWord').oninput = refreshSym; $('#symCode').oninput = refreshSym;
$$('#viewSeg button').forEach(b => b.onclick = () => { S.view = b.dataset.v; $$('#viewSeg button').forEach(x => x.classList.toggle('on', x === b)); renderedPages = []; renderPreview(); });
try { S.guides = localStorage.getItem('gdGuides') !== '0'; } catch { S.guides = true; }
$('#bGuides').classList.toggle('on', S.guides);
$('#bGuides').onclick = () => { S.guides = !S.guides; $('#bGuides').classList.toggle('on', S.guides); try { localStorage.setItem('gdGuides', S.guides ? '1' : '0'); } catch { } $('#pages').classList.toggle('guides', S.guides); };
$('#zIn').onclick = () => { S.fs = Math.min(40, S.fs + 2); renderPreview(); }; $('#zOut').onclick = () => { S.fs = Math.max(8, S.fs - 2); renderPreview(); };
/* Automatic two-way sync: the braille rows of the paragraph you are in stay level with that paragraph,
   while you type, move the cursor, or scroll either window. */
let syncLock = 0, rafE = 0, rafP = 0;
function alignPreview(i, typing) {
  if (!$('#preview').offsetParent) return;   // the preview is in its own window
  const rows = $$(`#pages .row[data-b="${i}"]`), blk = $(`#blocks .block[data-i="${i}"]`); if (!rows.length || !blk) return;
  const ed = $('#blocks').getBoundingClientRect(), pv = $('#pages'), pr = pv.getBoundingClientRect(), b = blk.getBoundingClientRect();
  const target = typing ? rows[rows.length - 1] : rows[0];
  let off = (typing ? b.bottom - 34 : b.top + 6) - ed.top;                 // where the paragraph sits in the text window
  off = Math.max(24, Math.min(off, Math.min(ed.height, pr.height) - 60));
  const delta = target.getBoundingClientRect().top - pr.top - off;
  if (Math.abs(delta) > 2) { syncLock = performance.now() + 250; pv.scrollTop += delta; }
}
$('#blocks').addEventListener('scroll', () => {
  if (performance.now() < syncLock) return; cancelAnimationFrame(rafE);
  rafE = requestAnimationFrame(() => { const ed = $('#blocks').getBoundingClientRect(); const bl = $$('#blocks .block').find(x => x.getBoundingClientRect().bottom > ed.top + 30); if (bl) alignPreview(+bl.dataset.i, false); });
});
$('#pages').addEventListener('scroll', () => {
  if (performance.now() < syncLock) return; cancelAnimationFrame(rafP);
  rafP = requestAnimationFrame(() => {
    const pv = $('#pages'), pr = pv.getBoundingClientRect(); const row = $$('#pages .row[data-b]').find(r => +r.dataset.b >= 0 && r.getBoundingClientRect().top >= pr.top + 20); if (!row) return;
    const blk = $(`#blocks .block[data-i="${row.dataset.b}"]`); if (!blk) return; const ed = $('#blocks'), er = ed.getBoundingClientRect();
    const off = Math.max(24, row.getBoundingClientRect().top - pr.top), delta = blk.getBoundingClientRect().top - er.top - off;
    if (Math.abs(delta) > 2) { syncLock = performance.now() + 250; ed.scrollTop += delta; }
  });
});
window.addEventListener('resize', () => alignPreview(S.sel, false));
$('#bLearned').onclick = () => {
  const l = $('#aiLearned'); l.hidden = !l.hidden; if (l.hidden) return; l.innerHTML = '';
  l.append(el('b', {}, 'How the AI understands your signs (learned from the dictionary)'), el('ul', {}, advisor().knowledge().map(t => el('li', {}, t))),
    el('div', { class: 'note' }, 'Ideas are built from these rules and from the real dots of each character (mirror image, arrows, repeated persons, joined signs). You always choose.'));
};
$('#pages').addEventListener('click', e => { const r = e.target.closest('.row'); if (!r) return; const b = +r.dataset.b; if (b >= 0) { selectBlock(b); focusBlock(b); } });
document.addEventListener('keydown', e => {
  if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y') && !document.querySelector('dialog[open]')) {
    const t = e.target, outside = t && t.closest && t.closest('input, select, textarea') && !t.closest('#blocks');   // other text boxes keep their own undo
    if (!outside) { e.preventDefault(); if (e.key.toLowerCase() === 'y' || e.shiftKey) redo(); else undo(); return; }
  }
  if (S.range && !document.querySelector('dialog[open]') && (e.key === 'Delete' || e.key === 'Escape') && (e.target === document.body || (e.target.closest && e.target.closest('#selBar')))) { e.preventDefault(); if (e.key === 'Delete') deleteRange(); else $('#selNone').click(); return; }
  if (runStyleKey(e)) return;
  if (e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key)) { const st = S.styles[+e.key - 1]; if (st) { e.preventDefault(); applyStyle(st.id); } }
  else if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(false); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'e') { e.preventDefault(); exportBrl(); }
  else if (e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'p') { e.preventDefault(); pvOpen(); }
});
document.addEventListener('selectionchange', () => { const a = document.activeElement; if (a && a.tagName === 'TEXTAREA' && a.closest('#blocks')) { S.caret = { b: S.sel, pos: a.selectionStart }; pvCaret(); } });
['keyup', 'click', 'input', 'focusin'].forEach(ev => $('#blocks').addEventListener(ev, () => pvCaret()));
window.addEventListener('focus', () => pvCaret(true));
window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
(async () => { FOLDER = !(await probeServer()); if (FOLDER) await connectFolder(); boot(); })();
