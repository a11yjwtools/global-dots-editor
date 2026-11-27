/* Global Dots Editor - knowledge base: documents the team adds (data\knowledge\*) that the AI can search and use.
   Offline, no libraries: documents are cut into passages and ranked with BM25 (a standard keyword-relevance formula). */
'use strict';
const KB = {
  docs: [], chunks: [], df: new Map(), avgLen: 1, loaded: false,

  STOP: new Set('a an and are as at be but by for from has have he her his i if in into is it its of on or our she so that the their them then there these they this to was we were what when where which who why will with you your do does did how can could should would about not no yes'.split(' ')),
  stem(w) { return w.length > 4 ? w.replace(/(ing|edly|ed|es|s)$/, '') : (w.length > 3 ? w.replace(/s$/, '') : w); },
  tokens(s) { return (String(s).toLowerCase().match(/[\p{L}\p{N}’']+/gu) || []).map(w => w.replace(/’/g, "'")).filter(w => !KB.STOP.has(w)).map(KB.stem); },

  async load() {
    const docs = await API.json('/api/knowledge');
    KB.docs = docs.filter(d => !/\.brl$/i.test(d.name));
    KB.chunks = []; KB.df = new Map();
    for (const d of KB.docs) KB.cut(d).forEach((text, i) => KB.chunks.push({ doc: d.name, n: i + 1, text, toks: null }));
    let total = 0;
    for (const c of KB.chunks) {
      c.toks = KB.tokens(c.doc.replace(/\.[^.]+$/, '') + ' ' + c.text); total += c.toks.length;
      c.tf = new Map(); c.toks.forEach(t => c.tf.set(t, (c.tf.get(t) || 0) + 1));
      c.tf.forEach((_, t) => KB.df.set(t, (KB.df.get(t) || 0) + 1));
    }
    KB.avgLen = KB.chunks.length ? total / KB.chunks.length : 1; KB.loaded = true;
    return KB.docs;
  },

  /** cut a document into passages of about 120-700 characters, keeping the last heading with each passage */
  cut(d) {
    const out = []; let heading = '', buf = '';
    const flush = () => { const t = buf.trim(); if (t.length > 20) out.push((heading && !t.startsWith(heading) ? heading + '\n' : '') + t); buf = ''; };
    for (const raw of d.text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) { if (buf.length > 120) flush(); continue; }
      if (line.length < 70 && !/[.!?;,]$/.test(line) && (/^#{1,6}\s/.test(line) || line === line.toUpperCase() || /:$/.test(line))) { flush(); heading = line.replace(/^#+\s*/, ''); continue; }
      if (buf.length + line.length > 700) flush();
      buf += (buf ? '\n' : '') + line;
      if (buf.length > 600) flush();
    }
    flush(); return out;
  },

  search(query, k = 5) {
    const qt = [...new Set(KB.tokens(query))]; if (!qt.length || !KB.chunks.length) return [];
    const N = KB.chunks.length, k1 = 1.5, b = 0.75, phrase = query.toLowerCase().trim();
    const res = [];
    for (const c of KB.chunks) {
      let s = 0;
      for (const t of qt) {
        const f = c.tf.get(t); if (!f) continue;
        const n = KB.df.get(t), idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.toks.length / KB.avgLen));
      }
      if (s > 0 && phrase.length > 6 && c.text.toLowerCase().includes(phrase)) s *= 1.5;
      if (s > 0) res.push({ ...c, score: s });
    }
    res.sort((a, b) => b.score - a.score);
    const top = res.slice(0, k), max = top.length ? top[0].score : 1;
    return top.filter(r => r.score > max * 0.2).map(r => ({ ...r, qt }));
  },

  /** words/phrases of the question that have a sign in the dictionary -> [{word, code}] */
  dictHits(query, dict) {
    const words = (String(query).match(/[\p{L}’']+/gu) || []).map(w => w.toUpperCase()), seen = new Set(), out = [];
    for (let i = 0; i < words.length; i++) for (const n of [3, 2, 1]) {
      const phrase = normKey(words.slice(i, i + n).join(' ')); if (words.length < i + n || seen.has(phrase)) continue;
      const code = dict.words.get(phrase); if (code) { seen.add(phrase); out.push({ word: phrase, code }); break; }
    }
    return out;
  },

  /** the prompt that makes a language model answer ONLY from the team's documents */
  prompt(question, hits, dictHits) {
    const src = hits.map((h, i) => `[${i + 1}] (${h.doc})\n${h.text}`).join('\n\n');
    const dh = dictHits.length ? `\nSigns from the current dictionary: ${dictHits.map(d => d.word + ' = ' + d.code).join('; ')}\n` : '';
    return `Use ONLY the sources below to answer the question about Global Dots. Quote codes exactly as written. If the sources do not contain the answer, say so plainly and do not guess. Cite the sources you used like [1], [2]. Be brief.\n\nSOURCES:\n${src || '(no matching passages)'}\n${dh}\nQUESTION: ${question}`;
  },

  /** highlight the question words inside a passage (returns DOM nodes) */
  mark(text, qt) {
    const frag = document.createDocumentFragment(); if (!qt.length) { frag.append(text); return frag; }
    for (const part of text.split(/([\p{L}\p{N}’']+)/u)) {
      if (qt.includes(KB.stem(part.toLowerCase().replace(/’/g, "'"))) && !KB.STOP.has(part.toLowerCase())) { const m = document.createElement('mark'); m.textContent = part; frag.append(m); } else frag.append(part);
    }
    return frag;
  }
};
