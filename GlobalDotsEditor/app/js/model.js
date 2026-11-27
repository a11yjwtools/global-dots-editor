/* Global Dots Editor - "GD-Mini": small AI models written from scratch (no libraries, fully offline).
   1. StyleModel  - naive Bayes that learns which style you give to which kind of sentence.
   2. WordModel   - bigram language model that learns your vocabulary and suggests next words.
   3. Similar()   - edit-distance + stem matching to find dictionary words close to an unknown word.
   4. CodeGen     - character-trigram model trained on the existing sign codes; proposes NEW unused codes. */
'use strict';

/* --------------------------------------------------------------- helpers */
function words(text) { return (String(text).toLowerCase().match(/[a-zà-ÿ’']+/g) || []); }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

function editDistance(a, b) {          // Damerau-Levenshtein
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  const d = Array.from({ length: m + 1 }, (_, i) => { const r = new Array(n + 1).fill(0); r[0] = i; return r; });
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}

/* ----------------------------------------------------------- StyleModel */
class StyleModel {
  constructor(data) { this.projects = (data && data.projects) || {}; this._build(); }
  static feats(text) {
    const w = words(text), f = [];
    for (const x of w) if (x.length > 1) f.push('w:' + x);
    f.push('len:' + (w.length <= 3 ? 's' : w.length <= 8 ? 'm' : w.length <= 16 ? 'l' : 'xl'));
    if (w[0]) f.push('first:' + w[0]);
    if (/\?\s*$/.test(text)) f.push('q'); if (/[.!]\s*$/.test(text)) f.push('endp'); if (!/[.?!,;:]\s*$/.test(text)) f.push('noend');
    if (/^\s*\d/.test(text)) f.push('num'); if (/^[A-Z][^a-z]*$/.test(text.trim()) && w.length) f.push('allcaps');
    if (/[“"]/.test(text)) f.push('quote');
    return f;
  }
  setProject(name, examples) { this.projects[name] = examples.filter(e => e.text && e.text.trim() && e.style !== 'pagebreak').slice(0, 2000); this._build(); }
  _build() {
    this.cls = {}; this.feat = {}; this.vocab = new Set(); this.n = 0;
    for (const ex of Object.values(this.projects).flat()) {
      this.n++; this.cls[ex.style] = (this.cls[ex.style] || 0) + 1;
      const t = this.feat[ex.style] || (this.feat[ex.style] = { total: 0, c: {} });
      for (const f of StyleModel.feats(ex.text)) { t.c[f] = (t.c[f] || 0) + 1; t.total++; this.vocab.add(f); }
    }
  }
  ready() { return this.n >= 8 && Object.keys(this.cls).length >= 2; }
  predict(text) {
    if (!this.ready() || !text.trim()) return [];
    const fs = StyleModel.feats(text), V = this.vocab.size + 1, out = [];
    for (const s of Object.keys(this.cls)) {
      const t = this.feat[s]; let lp = Math.log(this.cls[s] / this.n);
      for (const f of fs) lp += Math.log(((t.c[f] || 0) + 0.5) / (t.total + 0.5 * V));
      out.push({ style: s, lp });
    }
    const mx = Math.max(...out.map(o => o.lp)); let z = 0; out.forEach(o => { o.p = Math.exp(o.lp - mx); z += o.p; });
    out.forEach(o => o.p /= z); return out.sort((a, b) => b.p - a.p).slice(0, 3);
  }
  toJSON() { return { projects: this.projects }; }
}

/* ------------------------------------------------------------ WordModel */
class WordModel {
  constructor(StyleM) { this.sm = StyleM; this.uni = {}; this.bi = {}; this.rebuild(); }
  rebuild(dictWords) {
    this.uni = {}; this.bi = {};
    for (const ex of Object.values(this.sm.projects).flat()) {
      const w = words(ex.text);
      w.forEach((x, i) => { this.uni[x] = (this.uni[x] || 0) + 1; if (i) { const p = w[i - 1]; (this.bi[p] || (this.bi[p] = {}))[x] = (this.bi[p][x] || 0) + 1; } });
    }
    if (dictWords) this.dict = dictWords.map(w => w.toLowerCase());
  }
  next(prev, prefix, k = 6) {
    prefix = (prefix || '').toLowerCase(); const sc = new Map();
    const b = this.bi[(prev || '').toLowerCase()] || {};
    for (const [w, c] of Object.entries(b)) if (w.startsWith(prefix)) sc.set(w, (sc.get(w) || 0) + 3 * c);
    for (const [w, c] of Object.entries(this.uni)) if (prefix && w.startsWith(prefix) && w !== prefix) sc.set(w, (sc.get(w) || 0) + c);
    if (prefix.length > 1) for (const w of (this.dict || [])) if (!w.includes(' ') && w.startsWith(prefix) && w !== prefix) sc.set(w, (sc.get(w) || 0) + 0.5);
    return [...sc.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(e => e[0]);
  }
}

/* -------------------------------------------------------------- Similar */
const SUFFIXES = ['ations', 'ation', 'ments', 'ment', 'ness', 'ings', 'ing', 'ers', 'er', 'ed', 'es', 'ly', 'ies', 's', '’s', "'s", 'ion', 'al', 'ful', 'less', 'ity'];
function stemCandidates(word) {
  const w = word.toLowerCase().replace(/'/g, '’'), out = new Set([w]);
  for (const s of SUFFIXES) if (w.length > s.length + 2 && w.endsWith(s)) {
    const b = w.slice(0, -s.length); out.add(b); out.add(b + 'e'); out.add(b + 'y');
    if (b.length > 2 && b[b.length - 1] === b[b.length - 2]) out.add(b.slice(0, -1));
    if (s === 'ies') out.add(b + 'y');
  }
  return [...out];
}
/** Find dictionary entries close to an unknown word. Returns [{key, code, why}] best first. */
function similarEntries(word, dict, limit = 5) {
  const w = word.toLowerCase(), res = new Map(), stems = stemCandidates(w);
  for (const [key, code] of dict.words) {
    if (!code) continue;
    const k = key.toLowerCase(); let score = 0, why = '';
    if (stems.includes(k)) { score = 100 - Math.abs(k.length - w.length); why = 'same word root'; }
    else if (k.length > 3 && (w.startsWith(k) || k.startsWith(w))) { score = 70; why = 'shares the beginning'; }
    else if (!k.includes(' ') && w.length >= 5 && k.length >= 5) { const d = editDistance(w, k); if (d <= Math.max(1, Math.floor(Math.max(w.length, k.length) / 4))) { score = 50 - d * 10; why = 'looks similar (typo?)'; } }
    if (score > 0) res.set(key, { key, code, why, score });
  }
  return [...res.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/* -------------------------------------------------------------- CodeGen */
class CodeGen {
  constructor(dict) {
    this.used = new Set(dict.codes.keys());
    this.tri = {}; this.lens = []; this.last = {};
    for (const raw of dict.codes.keys()) {
      const c = raw.replace(/\s+/g, ''); if (!c || c.length > 8) continue;
      this.lens.push(c.length);
      const s = '^^' + c + '$';
      for (let i = 2; i < s.length; i++) { const ctx = s.slice(i - 2, i), ch = s[i]; (this.tri[ctx] || (this.tri[ctx] = {}))[ch] = (this.tri[ctx][ch] || 0) + 1; }
      this.last[c[c.length - 1]] = (this.last[c[c.length - 1]] || 0) + 1;
    }
  }
  _sample(rng) {
    let s = '^^', out = '';
    for (let n = 0; n < 8; n++) {
      const t = this.tri[s.slice(-2)]; if (!t) break;
      const tot = Object.values(t).reduce((a, b) => a + b, 0); let r = rng() * tot, pick = '$';
      for (const [ch, c] of Object.entries(t)) { r -= c; if (r <= 0) { pick = ch; break; } }
      if (pick === '$') break; out += pick; s += pick;
    }
    return out;
  }
  _score(c) { const s = '^^' + c + '$'; let lp = 0; for (let i = 2; i < s.length; i++) { const t = this.tri[s.slice(i - 2, i)] || {}, tot = Object.values(t).reduce((a, b) => a + b, 1); lp += Math.log(((t[s[i]] || 0) + 0.1) / (tot + 3)); } return lp / (s.length - 2); }
  /** Propose unused codes for a new word. base = optional related entry {code} for a derived variant. */
  suggest(word, base, k = 5) {
    const rng = mulberry32(hashStr(word.toLowerCase())), seen = new Set(), cand = [];
    if (base) {
      const bc = base.code.replace(/ /g, '').trim();
      const marks = Object.entries(this.last).sort((a, b) => b[1] - a[1]).map(e => e[0]).slice(0, 6);
      for (const m of marks) { const c = bc + m; if (!this.used.has(c) && !seen.has(c)) { seen.add(c); cand.push({ code: c, score: this._score(c) + 1, why: 'related to ' + base.key } ); } }
    }
    for (let n = 0; n < 600 && cand.length < 40; n++) {
      const c = this._sample(rng);
      if (c.length < 2 || c.length > 6 || /^[ -]+$/.test(c) || this.used.has(c) || seen.has(c)) continue;
      seen.add(c); cand.push({ code: c, score: this._score(c) - Math.abs(c.length - 4) * 0.15, why: 'new pattern in the style of existing signs' });
    }
    return cand.sort((a, b) => b.score - a.score).slice(0, k);
  }
}

/* --------------------------------------------------------- DesignAdvisor */
/* Global Dots signs are small pictures made of cells. This advisor learns from the dictionary HOW signs are built
   (a sign made of two other signs, a prefix that always means "time", mirror image = opposite ...) and uses the real
   dot geometry (see ABRAILLE / mirrorCode in core.js) to propose pictorial ideas for a new word. */
const LEX = {
  forward: 'forward ahead next onward onwards toward towards proceed advance progress continue follow lead',
  backward: 'back backward backwards return previous retreat withdraw former',
  up: 'up rise raise increase higher ascend grow grew growth more elevate',
  down: 'down fall lower decrease drop less reduce descend shrink',
  many: 'many group groups crowd crowds community communities everyone everybody nations nation families multitude society',
  timeFwd: 'future later after afterward afterwards tomorrow soon eventually',
  timeBack: 'past ago before earlier previously yesterday once',
};
const LEXSET = Object.fromEntries(Object.entries(LEX).map(([k, v]) => [k, new Set(v.split(' '))]));
const OPPOSITES = [['good', 'bad'], ['happy', 'sad'], ['big', 'small'], ['strong', 'weak'], ['true', 'false'], ['life', 'death'], ['live', 'die'], ['old', 'new'], ['love', 'hate'], ['begin', 'end'], ['open', 'close'], ['light', 'dark'], ['in', 'out'], ['come', 'go'], ['give', 'take'], ['win', 'lose'], ['peace', 'war'], ['rich', 'poor'], ['easy', 'hard'], ['full', 'empty'], ['yes', 'no'], ['right', 'wrong'], ['friend', 'enemy'], ['faith', 'doubt'], ['hope', 'despair'], ['joy', 'sorrow'], ['improve', 'decline'], ['obey', 'disobey'], ['accept', 'reject']];
const VERTICAL = [['up', 'down'], ['rise', 'fall'], ['increase', 'decrease'], ['high', 'low'], ['above', 'below'], ['grow', 'shrink'], ['raise', 'lower'], ['more', 'less']];

class DesignAdvisor {
  constructor(dict, codegen) { this.dict = dict; this.codegen = codegen; this.cache = new Map(); this.learn(); }
  code(word) { const c = this.dict.words.get(normKey(word)); return c ? c.replace(/ /g, '') : ''; }
  learn() {
    const entries = [...this.dict.words].filter(([k, c]) => c && /^[A-Z’ ]+$/.test(k)).map(([k, c]) => [k, c.replace(/ /g, '')]);
    const byCode = new Map(); for (const [k, c] of entries) if (!byCode.has(c)) byCode.set(c, k);
    this.byCode = byCode; this.comps = [];
    for (const [k, c] of entries) {
      if (c.length < 3) continue; let best = null;
      for (let i = 1; i < c.length; i++) {
        let a = c.slice(0, i), b = c.slice(i); if (a.endsWith('-')) a = a.slice(0, -1); if (b.startsWith('-')) b = b.slice(1);
        if (!a || !b || (a.length === 1 && b.length === 1) || !byCode.has(a) || !byCode.has(b) || byCode.get(a) === k || byCode.get(b) === k) continue;
        const sc = Math.min(a.length, b.length); if (!best || sc > best.sc) best = { sc, word: k, a: byCode.get(a), aCode: a, b: byCode.get(b), bCode: b };
      }
      if (best) this.comps.push(best);
    }
    const grp = (key, kind) => { const m = new Map(); this.comps.forEach(c => { const g = m.get(c[key]) || { kind, code: c[key], word: key === 'aCode' ? c.a : c.b, examples: [] }; g.examples.push(c.word); m.set(c[key], g); }); return [...m.values()].filter(g => g.examples.length >= 2); };
    this.patterns = [...grp('aCode', 'prefix'), ...grp('bCode', 'suffix')].sort((a, b) => b.examples.length - a.examples.length);
    const g = n => this.code(n);
    this.k = { person: g('PERSON') || 'L', people: g('PEOPLE'), go: g('GO') || '333O', come: g('COME') || '[333', time: g('TIME') || ';B' };
  }
  /** Human-readable list of what was learned (for the panel and for Ollama). */
  knowledge() {
    const out = [];
    if (this.k.person) out.push(`${this.k.person} = a standing person; ${this.k.people || this.k.person.repeat(3)} = people`);
    out.push(`${this.k.go} = arrow pointing right (go/forward); ${this.k.come} = its mirror image, an arrow pointing left (come/back)`);
    if (this.byCode.has('-7=') || this.byCode.has('=7-')) out.push('IMPROVE -7= and DECLINE =7- are mirror images: the opposite of a sign is its mirror image');
    this.patterns.slice(0, 6).forEach(p => out.push(`${p.kind === 'prefix' ? p.code + ' + …' : '… + ' + p.code} (${p.word}) is used in ${p.examples.slice(0, 4).join(', ')}`));
    return out;
  }
  _arrows(dir) {
    const r = []; for (const [shaft, head] of [[3, 'O'], [2, 'O'], [4, 'O'], [3, '>'], [4, '>'], [2, '>']]) r.push('3'.repeat(shaft) + head);
    return dir === 'right' ? r : r.map(mirrorCode);
  }
  /** Suggest sign ideas for a word. Returns [{code, kind, why, score}] best first. */
  ideas(word, limit = 8) {
    const key = word.toLowerCase() + '|' + this.dict.version; if (this.cache.has(key)) return this.cache.get(key).slice(0, limit);
    const w = word.toLowerCase().replace(/’/g, "'"), out = [], used = this.dict.codes, add = (code, kind, why, score) => { if (code && !out.some(o => o.code === code)) out.push({ code, kind, why, score }); };
    const stems = stemCandidates(w).filter(s => s !== w && this.code(s)); const base = stems[0];
    // 1) same sign as the root word (plural, -ing, -ed ...)
    if (base) add(this.code(base), 'same', `Same sign as ${base.toUpperCase()} (it is the same word with an ending)`, 100);
    // 2) doer: person + root   (PREACHER = L + PREACH)
    if (base && /(er|ers|or|ors|ist|ists)$/.test(w)) add(this.k.person + this.code(base), 'doer', `Person + ${base.toUpperCase()} — a standing person doing it, like PREACHER`, 95);
    // 3) opposite = mirror image (IMPROVE ⇄ DECLINE, GO ⇄ COME)
    const pre = /^(un|dis|non|in|im|ir|mis)(.{3,})$/.exec(w);
    if (pre && this.code(pre[2])) add(mirrorCode(this.code(pre[2])), 'opposite', `Opposite of ${pre[2].toUpperCase()}: its mirror image, like IMPROVE ⇄ DECLINE`, 92);
    for (const [a, b] of OPPOSITES) for (const [x, y] of [[a, b], [b, a]]) if (w === x && this.code(y)) add(mirrorCode(this.code(y)), 'opposite', `Opposite of ${y.toUpperCase()}: its mirror image, like GO ⇄ COME`, 90);
    for (const [a, b] of VERTICAL) for (const [x, y] of [[a, b], [b, a]]) if (w === x && this.code(y)) add(flipCode(this.code(y)), 'opposite', `Upside-down version of ${y.toUpperCase()} (up ⇄ down)`, 88);
    // 4) time words = TIME + arrow
    if (LEXSET.timeFwd.has(w)) this._arrows('right').forEach((a, i) => add(this.k.time + a, 'arrow', `TIME + arrow pointing right (towards the future), like FUTURE ${this.k.time}${this.k.go}`, 86 - i));
    if (LEXSET.timeBack.has(w)) this._arrows('left').forEach((a, i) => add(this.k.time + a, 'arrow', `TIME + arrow pointing left (back in time), like PAST`, 86 - i));
    // 5) direction words = arrow picture
    if (LEXSET.forward.has(w)) this._arrows('right').forEach((a, i) => add(a, 'arrow', `An arrow pointing right: a line of ${'3'} cells (⠒) with the head ${a.slice(-1)} (${a.slice(-1) === 'O' ? 'a ▷ shape' : 'a hook'})`, 84 - i));
    if (LEXSET.backward.has(w)) this._arrows('left').forEach((a, i) => add(a, 'arrow', `An arrow pointing left: the mirror image of a right arrow`, 84 - i));
    // 6) up / down = rising or falling dots
    if (LEXSET.up.has(w)) ["'1A", "'2L", "'1A@", "'2L"].forEach((c, i) => add(c, 'shape', 'Dots climbing step by step (low → high), like a rising line', 80 - i));
    if (LEXSET.down.has(w)) ['A1\'', 'L2\'', '@A1\''].forEach((c, i) => add(c, 'shape', 'Dots falling step by step (high → low), like a falling line', 80 - i));
    // 7) many / group = repeated persons
    if (LEXSET.many.has(w) || /(ities|ations|ships)$/.test(w)) { add(this.k.person.repeat(4), 'repeat', 'More standing persons than PEOPLE — a crowd', 74); if (base) add(this.k.people + '-' + this.code(base), 'repeat', `People + ${base.toUpperCase()}, like JEHOVAH’S WITNESSES = people-Jehovah`, 76); }
    // 8) phrase of known signs = joined with a hyphen (ASSEMBLY HALL = PCC?-====)
    const parts = w.split(/[\s-]+/).filter(Boolean);
    if (parts.length > 1 && parts.every(p => this.code(p) || this.code(stemCandidates(p).find(s => this.code(s)) || ''))) { const cs = parts.map(p => this.code(p) || this.code(stemCandidates(p).find(s => this.code(s)))); add(cs.join('-'), 'join', `The signs of ${parts.map(p => p.toUpperCase()).join(' + ')} joined with a hyphen, like KINGDOM HALL`, 85); add(cs.join(''), 'join', 'The same signs written together', 70); }
    // 9) bookends: =base= means "solid / certain" (TRUE = =333=) — only when the word is a real new meaning, not just an ending
    if (base && !out.some(o => o.kind === 'same')) add('=' + this.code(base) + '=', 'pattern', `${base.toUpperCase()} between two solid cells, like TRUE =333=`, 45);
    // 11) generated in the style of existing signs
    this.codegen.suggest(word, base ? { key: base.toUpperCase(), code: this.code(base) } : null, 3).forEach((c, i) => add(c.code, 'new', c.why, 30 - i));
    const res = out.filter(o => o.kind === 'same' || !used.has(o.code)).sort((a, b) => b.score - a.score);
    this.cache.set(key, res); return res.slice(0, limit);
  }
}

if (typeof module !== 'undefined') module.exports = { StyleModel, WordModel, CodeGen, similarEntries, editDistance, stemCandidates, words };
