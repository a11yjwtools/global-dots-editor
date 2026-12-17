/* Global Dots Editor - core: rules parser, translator, page layout. No dependencies. */
'use strict';
const NBSP = ' ';

/* ---------------------------------------------------------------- rules */
function normKey(s) { return String(s).toUpperCase().replace(/['`´‘]/g, '’').replace(/\s+/g, ' ').trim(); }

/** Parse rules.txt text -> [{key, code}] (input class 1/2 rules without context; numbers handled by engine). */
function parseRules(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, '');
    const sk = /^#\s*SKIP\s+(.+?)\s*$/i.exec(line);       // "# SKIP WORD" = word needs no sign
    if (sk) { out.push({ key: sk[1], code: '', skip: true }); continue; }
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = /^(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cls = m[1], rest = m[2];
    if (cls !== '1' && cls !== '2') continue;
    const open = rest.indexOf('[');
    if (open < 0) continue;
    const close = rest.indexOf(']', open + 1);
    if (close < 0) continue;
    const eq = rest.indexOf('=', close);
    if (eq < 0) continue;
    const left = rest.slice(0, open).trim(), right = rest.slice(close + 1, eq).trim();
    if (left || right) continue;                       // context rules are not simple word signs
    const key = rest.slice(open + 1, close);
    if (!key.trim() && key !== ' ') continue;
    if (key === ' ' || /^\d$/.test(key) || key.includes('<<') || key.includes('>>')) continue;
    let rhs = rest.slice(eq + 1).replace(/[\r\n]+$/, '');
    rhs = rhs.replace(/[ \t]+(-|\d+)$/, '');           // remove the "next state" marker
    rhs = rhs.replace(/\|/g, '').replace(/^ +| +$/g, '');
    if (!rhs) continue;
    out.push({ key: key.trim(), code: rhs });
  }
  return out;
}

/** Build a dictionary from rule entries (later entries override earlier ones). */
function buildDictionary(entryLists) {
  const words = new Map(), punct = new Map(), sources = new Map();
  let maxWords = 1;
  for (const [list, tag] of entryLists) {
    for (const e of list) {
      const k = normKey(e.key);
      if (!k) continue;
      if (/^[A-ZÀ-ÖØ-Þ0-9’]/.test(k) || k.length > 1) {
        words.set(k, e.code); sources.set(k, tag);
        maxWords = Math.max(maxWords, k.split(' ').length);
      } else { punct.set(e.key, e.code); sources.set(e.key, tag); }
    }
  }
  const codes = new Map();
  for (const [k, c] of words) { const d = c.replace(/ /g, ' ').trim(); if (d && !codes.has(d)) codes.set(d, k); }
  return { words, punct, maxWords, sources, codes, version: Math.random() };
}

/* ----------------------------------------------------------- translation */
const DIGIT = { 0: 'J', 1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'E', 6: 'F', 7: 'G', 8: 'H', 9: 'I' };
function numberCode(s) { let o = '#'; for (const ch of s) o += (DIGIT[ch] !== undefined ? DIGIT[ch] : ch === ',' ? '1' : ch === '.' ? '4' : ch); return o; }

function tokenizeSource(text) {
  const re = /(\s+)|(\d+(?:[.,]\d+)*)|([A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’\-][A-Za-zÀ-ÖØ-öø-ÿ]+)*)|([\s\S])/y;
  const toks = []; let m; re.lastIndex = 0;
  while (re.lastIndex < text.length && (m = re.exec(text))) {
    if (m[1]) toks.push({ t: 's', v: m[1] });
    else if (m[2]) toks.push({ t: 'n', v: m[2] });
    else if (m[3]) toks.push({ t: 'w', v: m[3] });
    else toks.push({ t: 'p', v: m[4] });
    if (m[0] === '') break;
  }
  return toks;
}

/** Translate plain text into Global Dots ASCII. Returns { code, unknown:[{word,type}] }. */
function translate(text, dict) {
  const src = String(text).replace(/\u00a0/g, ' '), toks = tokenizeSource(src);
  { let p = 0; toks.forEach(k => { k.s = p; p += k.v.length; k.e = p; }); }   // character positions in the source text
  const units = [], unknown = [], bad = [], skip = [];
  const add = (t, extra) => units.push(Object.assign({ text: t, gb: t.startsWith(NBSP), ga: t.endsWith(NBSP) }, extra));
  const unk = (word, type, k) => { /* no sign = nothing is written; the word is only reported in `unknown` */ if (k) bad.push({ s: k.s, e: k.e }); if (!unknown.some(u => u.word.toLowerCase() === word.toLowerCase())) unknown.push({ word, type }); };
  const isNum = k => k && k.t === 'n';
  let i = 0;
  while (i < toks.length) {
    const k = toks[i];
    if (k.t === 's') { i++; continue; }
    if (k.t === 'n') { add(numberCode(k.v), { s: k.s, e: k.e }); i++; continue; }
    if (k.t === 'w') {
      // longest phrase first (multi-word signs such as HOW MANY, HOLY SPIRIT)
      const words = [], idx = []; let j = i;
      while (words.length < dict.maxWords && j < toks.length && toks[j].t === 'w') {
        words.push(toks[j].v); idx.push(j);
        if (toks[j + 1] && toks[j + 1].t === 's' && toks[j + 2] && toks[j + 2].t === 'w') j += 2; else break;
      }
      let done = false;
      for (let n = words.length; n >= 1 && !done; n--) {
        const key = normKey(words.slice(0, n).join(' '));
        if (dict.words.has(key)) { const c = dict.words.get(key), r = { s: toks[i].s, e: toks[idx[n - 1]].e }; if (c) add(c, r); else skip.push(r); i = idx[n - 1] + 1; done = true; }
      }
      if (done) continue;
      const w = k.v;
      if (/[-]/.test(w)) {                                   // hyphenated: try each part
        const parts = w.split('-').filter(Boolean);
        if (parts.every(p => dict.words.get(normKey(p)))) {
          parts.forEach((p, n) => { if (n) add('-', { gb: true, ga: true, s: k.s, e: k.e }); add(dict.words.get(normKey(p)), { s: k.s, e: k.e }); });
          i++; continue;
        }
      }
      unk(w, 'word', k); i++; continue;
    }
    // punctuation / symbols
    let ch = k.v;
    if (ch === '"') { const prev = toks[i - 1]; ch = (!prev || prev.t === 's') ? '“' : '”'; }
    if (ch === "'" ) ch = '’';
    if (ch === '-' && isNum(toks[i - 1]) && isNum(toks[i + 1])) { add('-', { gb: true, ga: true, s: k.s, e: k.e }); i++; continue; }
    if (dict.punct.has(ch)) add(dict.punct.get(ch), { s: k.s, e: k.e });
    else if (dict.words.has(normKey(ch))) add(dict.words.get(normKey(ch)), { s: k.s, e: k.e });
    else if (ch === '-') add('-', { s: k.s, e: k.e });
    else unk(ch, 'punct', k);
    i++;
  }
  let code = '';
  // "chunks" = the pieces of code that are never split by a line break (a word + its glued punctuation); each remembers
  // which part of the source text it came from, so the editor can show the original words on the same lines as the braille.
  const chunks = []; let curChunk = null;
  units.forEach((u, n) => {
    const p = units[n - 1], ns = units[n + 1] ? units[n + 1].s : src.length;
    if (n && !(p.ga || u.gb)) code += ' ';
    code += u.text;
    if (!curChunk || (n && !(p.ga || u.gb))) { curChunk = { t: '', s: u.s, e: u.e, ns }; chunks.push(curChunk); }
    curChunk.t += u.text; curChunk.e = u.e; curChunk.ns = ns;
  });
  const flat = [];   // a piece that contains a plain space is wrapped as several pieces (like code.split(' ')), all pointing at the same source
  chunks.forEach(c => c.t.split(' ').filter(Boolean).forEach(t => flat.push({ t, s: c.s, e: c.e, ns: c.ns })));
  return { code, unknown, chunks: flat, bad, skip };
}

/* ------------------------------------------------------------ page layout */
const DEFAULT_PAGE = { cols: 34, rows: 27, doubleSpace: true, pageNumber: true, firstPageNumber: 1 };

function decoLine(d, cols) {
  const ind = Math.max(0, d.indent | 0);
  const width = d.width > 0 ? Math.min(d.width, cols - ind) : cols - ind;
  const pat = d.pattern || '-';
  let s = ''; while (s.length < width) s += pat;
  return ' '.repeat(ind) + s.slice(0, width);
}

/** Wrap pieces of code into lines of at most `cols` cells. Returns [{ text, ind, center, from, to, cont }]:
 *  text = the finished line (indent / centring applied), from..to = which pieces are on it, cont = continuation of a very long piece. */
function wrapLines(chunks, first, rest, cols, center) {
  const lines = []; let cur = '', ind = first, from = -1, to = -1, cont = false, ws = [];
  const flush = () => { lines.push({ text: cur, ind, from, to, cont, ws }); cur = ''; ind = rest; from = -1; cont = false; ws = []; };
  chunks.forEach((c0, k) => {
    let c = c0, again = false;
    for (;;) {
      const avail = Math.max(1, center ? cols : cols - ind);
      if (!cur) { from = k; to = k; cont = again; ws = [{ k, a: 0, b: Math.min(c.length, avail) }]; if (c.length <= avail) { cur = c; break; } cur = c.slice(0, avail); c = c.slice(avail); flush(); again = true; continue; }
      if (cur.length + 1 + c.length <= avail) { ws.push({ k, a: cur.length + 1, b: cur.length + 1 + c.length }); cur += ' ' + c; to = k; break; }
      flush();
    }
  });
  if (cur) lines.push({ text: cur, ind, from, to, cont, ws });
  return lines.map(l => {
    const t = l.text.replace(/\u00a0/g, ' ');
    const off = center ? Math.max(0, Math.floor((cols - t.length) / 2)) : l.ind;
    return Object.assign(l, { center: !!center, off, text: ' '.repeat(off) + t });
  });
}
function wrapText(code, first, rest, cols, center) { return wrapLines(code.split(' ').filter(Boolean), first, rest, cols, center).map(l => l.text); }

function pageNumberText(n) { return '#' + String(n).split('').map(d => DIGIT[d]).join(''); }

/** blocks: [{style, code}], styles: {id: styleObj}. Returns {pages:[{rows:[{text,b}]}]} (rows padded to full page).
 *  Spacing rules:
 *   - the blank line (double spacing) goes only AFTER the last line of a paragraph, never between its run-over lines;
 *   - consecutive "box" paragraphs (any box styles) share ONE line before the first and ONE line after the last;
 *   - an "attached" paragraph (Dependent Thought) has no blank line between it and the paragraph above it,
 *     so the blank line only appears after the last dependent thought. */
function paginate(blocks, styles, S) {
  const cols = S.cols, cap = S.pageNumber ? S.rows - 1 : S.rows, dbl = S.doubleSpace;
  const styleOf = b => styles[b.style] || Object.values(styles)[0];
  const pages = []; let cur = [];
  const newPage = () => { pages.push(cur); cur = []; };
  const linesOf = (blk, st) => {
    const pieces = blk.chunks ? blk.chunks.map(c => c.t) : ((blk.code && blk.code.trim()) ? blk.code.split(' ').filter(Boolean) : []);
    return pieces.length ? wrapLines(pieces, st.indent1 | 0, st.indent2 | 0, cols, st.align === 'center') : [];
  };
  const srcOf = (blk, ln) => {   // the part of the ORIGINAL text that is written on this braille line
    const ch = blk.chunks, text = blk.text || ''; if (!ch || !text || !ch[ln.from]) return null;
    if (ln.cont) return { src: '…', ss: ch[ln.from].ns };
    const s = ln.from === 0 ? 0 : ch[ln.from].s, e = ch[ln.to].ns, raw = text.slice(s, e);
    return { src: raw.trim(), ss: s + (raw.length - raw.trimStart().length) };
  };
  const wordsOf = (blk, ln) => {   // [{ s, e, a, b }]: this word came from source characters s..e and is written in columns a..b of the line
    const ch = blk.chunks; if (!ch || !ln.ws) return undefined;
    return ln.ws.filter(w => ch[w.k]).map(w => ({ s: w.k === 0 ? 0 : ch[w.k].s, e: ch[w.k].ns, a: w.a + ln.off, b: w.b + ln.off }));
  };
  const isBox = b => { const s = styleOf(b); return !!s.box && !s.pageBreak; };
  const segs = [];                                         // [from, to] block ranges; a run of box paragraphs is one segment
  for (let i = 0; i < blocks.length;) {
    if (isBox(blocks[i])) { let j = i; while (j + 1 < blocks.length && isBox(blocks[j + 1])) j++; segs.push([i, j]); i = j + 1; }
    else { segs.push([i, i]); i++; }
  }
  for (const [from, to] of segs) {
    const first = styleOf(blocks[from]), last = styleOf(blocks[to]);
    if (first.pageBreak) { if (cur.length) newPage(); continue; }
    if (first.pageBreakBefore && cur.length) newPage();
    const items = [];
    const sp = b => { if (dbl) items.push({ t: 'sp', s: '', b }); };
    const decoPush = (d, b) => { items.push({ t: 'deco', s: decoLine(d, cols), b, d }); sp(b); };
    const attachedNext = i => { const n = blocks[i + 1]; return !!n && !!styleOf(n).attach && !styleOf(n).pageBreak; };
    if (first.blankBefore && !first.attach) items.push({ t: 'blank', s: '', b: from });
    if (first.lineBefore && first.lineBefore.on) decoPush(first.lineBefore, from);
    const closing = !!(last.lineAfter && last.lineAfter.on);
    for (let bi = from; bi <= to; bi++) {
      const lines = linesOf(blocks[bi], styleOf(blocks[bi]));
      lines.forEach(l => items.push({ t: 'text', s: l.text, b: bi, ln: l, blk: blocks[bi] }));
      if (lines.length && !(attachedNext(bi) && !(bi === to && closing))) sp(bi);   // blank only after the last (run-over) line of the last attached paragraph
    }
    if (last.lineAfter && last.lineAfter.on) decoPush(last.lineAfter, to);
    if (last.blankAfter && !attachedNext(to)) items.push({ t: 'blank', s: '', b: to });   // an explicit "blank line after" waits until the end of the attached group
    if (first.keepTogether || last.keepTogether) {
      let h = items.length; while (h && (items[h - 1].t === 'sp' || items[h - 1].t === 'blank')) h--;
      if (cur.length && cur.length + h > cap && h <= cap) newPage();
    }
    for (const it of items) {
      if (cur.length >= cap) newPage();
      if (!cur.length && (it.t === 'sp' || it.t === 'blank')) continue;
      cur.push(it);
    }
    if (last.pageBreakAfter && cur.length) newPage();
  }
  if (cur.length || !pages.length) pages.push(cur);
  return {
    pages: pages.map((items, pi) => {
      const rows = items.map(it => {
        const row = { text: it.s.padEnd(cols).slice(0, cols), b: it.t === 'sp' ? -1 : it.b, t: it.t, ib: it.b };   // t = kind of line, ib = the paragraph it belongs to
        if (it.t === 'text') { row.ind = it.ln.ind; row.center = it.ln.center; row.cells = it.ln.text.trim().length; Object.assign(row, srcOf(it.blk, it.ln) || {}); row.w = wordsOf(it.blk, it.ln); }
        if (it.t === 'deco') row.d = { indent: it.d.indent | 0, width: it.s.trim().length };
        return row;
      });
      while (rows.length < S.rows) rows.push({ text: ' '.repeat(cols), b: -1, t: 'pad', ib: -1 });
      if (S.pageNumber) rows[S.rows - 1] = { text: pageNumberText(S.firstPageNumber + pi).padStart(cols).slice(-cols), b: -1, pn: true, t: 'pn', ib: -1 };
      return { rows: rows.slice(0, S.rows) };
    })
  };
}

/** Build the embosser .brl text: CRLF lines, form feed between pages, Latin-1 safe. */
function buildBrl(layout, S) {
  const fix = s => s.replace(/[^\x00-\xff]/g, '?');
  return layout.pages.map(p => p.rows.map(r => fix(r.text.padEnd(S.cols).slice(0, S.cols))).join('\r\n') + '\r\n').join('\f');
}

/* ----------------------------------------------------------------- styles */
const DEFAULT_STYLES = [
  { id: 'title', name: 'Title', color: '#7c3aed', indent1: 0, indent2: 0, align: 'center', blankBefore: false, blankAfter: false, lineBefore: { on: false, pattern: '-', indent: 0, width: 0 }, lineAfter: { on: false, pattern: '-', indent: 0, width: 0 }, keepTogether: false, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'subheading', name: 'Subheading', color: '#0891b2', indent1: 2, indent2: 4, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: false, pattern: '-', indent: 2, width: 0 }, lineAfter: { on: false, pattern: '-', indent: 2, width: 0 }, keepTogether: false, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'paragraph', name: 'New Paragraph', color: '#475569', indent1: 4, indent2: 2, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: false, pattern: '-', indent: 2, width: 0 }, lineAfter: { on: false, pattern: '-', indent: 2, width: 0 }, keepTogether: false, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'main', name: 'Main Thought', color: '#2563eb', indent1: 4, indent2: 2, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: false, pattern: '-', indent: 2, width: 0 }, lineAfter: { on: false, pattern: '-', indent: 2, width: 0 }, keepTogether: false, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'dependent', name: 'Dependent Thought', color: '#16a34a', indent1: 6, indent2: 4, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: false, pattern: '-', indent: 4, width: 0 }, lineAfter: { on: false, pattern: '-', indent: 4, width: 0 }, keepTogether: false, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'boxmain', name: 'Box Main Thought', color: '#ea580c', indent1: 4, indent2: 4, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: true, pattern: '7', indent: 2, width: 32 }, lineAfter: { on: true, pattern: 'G', indent: 2, width: 32 }, keepTogether: true, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'boxdep', name: 'Box Dependent Thought', color: '#db2777', indent1: 6, indent2: 6, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: true, pattern: '7', indent: 4, width: 30 }, lineAfter: { on: true, pattern: 'G', indent: 4, width: 30 }, keepTogether: true, pageBreakBefore: false, pageBreakAfter: false, builtin: true },
  { id: 'pagebreak', name: 'Page Break', color: '#64748b', indent1: 0, indent2: 0, align: 'left', blankBefore: false, blankAfter: false, lineBefore: { on: false, pattern: '-', indent: 0, width: 0 }, lineAfter: { on: false, pattern: '-', indent: 0, width: 0 }, keepTogether: false, pageBreakBefore: false, pageBreakAfter: false, pageBreak: true, builtin: true }
];
/* box: consecutive box paragraphs share one line before the first and one after the last.
   attach: no blank line between this paragraph and the one above (Dependent Thought). */
DEFAULT_STYLES.forEach((s, i) => { s.box = s.id === 'boxmain' || s.id === 'boxdep'; s.attach = s.id === 'dependent' || s.id === 'boxdep'; s.key = 'Alt+' + (i + 1); });
/* key = the keyboard shortcut that applies this style (for example "Alt+1" or "Ctrl+Alt+T"); '' = none */
function migrateStyles(list) { list.forEach(s => { const d = DEFAULT_STYLES.find(x => x.id === s.id); if (s.box === undefined) s.box = d ? d.box : false; if (s.attach === undefined) s.attach = d ? d.attach : false; if (s.key === undefined) s.key = d ? d.key : ''; }); return list; }
function cloneStyles(list) { return JSON.parse(JSON.stringify(list)); }

/* ------------------------------------------------------------- dot atlas */
/* Every ASCII-braille character and the dots (1-6) it raises.  Dots:  1 4 / 2 5 / 3 6  (left column 1-2-3, right column 4-5-6). */
const ABRAILLE = { ' ': [], '!': [2,3,4,6], '"': [5], '#': [3,4,5,6], '$': [1,2,4,6], '%': [1,4,6], '&': [1,2,3,4,6], "'": [3], '(': [1,2,3,5,6], ')': [2,3,4,5,6], '*': [1,6], '+': [3,4,6], ',': [6], '-': [3,6], '.': [4,6], '/': [3,4], '0': [3,5,6], '1': [2], '2': [2,3], '3': [2,5], '4': [2,5,6], '5': [2,6], '6': [2,3,5], '7': [2,3,5,6], '8': [2,3,6], '9': [3,5], ':': [1,5,6], ';': [5,6], '<': [1,2,6], '=': [1,2,3,4,5,6], '>': [3,4,5], '?': [1,4,5,6], '@': [4], 'A': [1], 'B': [1,2], 'C': [1,4], 'D': [1,4,5], 'E': [1,5], 'F': [1,2,4], 'G': [1,2,4,5], 'H': [1,2,5], 'I': [2,4], 'J': [2,4,5], 'K': [1,3], 'L': [1,2,3], 'M': [1,3,4], 'N': [1,3,4,5], 'O': [1,3,5], 'P': [1,2,3,4], 'Q': [1,2,3,4,5], 'R': [1,2,3,5], 'S': [2,3,4], 'T': [2,3,4,5], 'U': [1,3,6], 'V': [1,2,3,6], 'W': [2,4,5,6], 'X': [1,3,4,6], 'Y': [1,3,4,5,6], 'Z': [1,3,5,6], '[': [2,4,6], '\\': [1,2,5,6], ']': [1,2,4,5,6], '^': [4,5], '_': [4,5,6] };
const SET2CHAR = {}; for (const [ch, d] of Object.entries(ABRAILLE)) SET2CHAR[d.join('')] = ch;
const MIRROR_H = { 1: 4, 2: 5, 3: 6, 4: 1, 5: 2, 6: 3 };   // left <-> right
const FLIP_V = { 1: 3, 2: 2, 3: 1, 4: 6, 5: 5, 6: 4 };     // top <-> bottom
function dotsOf(ch) { return ABRAILLE[ch] || []; }
function mapGlyph(ch, m) { const d = ABRAILLE[ch]; if (!d) return ch; return SET2CHAR[d.map(x => m[x]).sort((a, b) => a - b).join('')] || ch; }
/** Left-right mirror image of a whole sign: reverse the cells and mirror every cell (333O -> [333). */
function mirrorCode(code) { return [...code].reverse().map(c => mapGlyph(c, MIRROR_H)).join(''); }
/** Upside-down version of a sign (every cell flipped top <-> bottom). */
function flipCode(code) { return [...code].map(c => mapGlyph(c, FLIP_V)).join(''); }
/** Small text picture of a cell, e.g. for tooltips. */
function cellPicture(ch) { const d = dotsOf(ch); const p = n => d.includes(n) ? '●' : '○'; return `${p(1)}${p(4)}\n${p(2)}${p(5)}\n${p(3)}${p(6)}`; }

if (typeof module !== 'undefined') module.exports = { parseRules, buildDictionary, translate, paginate, wrapLines, wrapText, buildBrl, DEFAULT_STYLES, DEFAULT_PAGE, migrateStyles, normKey, pageNumberText, ABRAILLE, dotsOf, mirrorCode, flipCode };
