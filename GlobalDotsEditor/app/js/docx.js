/* Global Dots Editor - reading text files for "Import text...".
   - readDocx(buffer)   : a Word .docx file  ->  [{ text, kind }]  (kind: 'title' | 'heading' | 'text')
   - decodeText(buffer) : a plain text file in any usual encoding (UTF-8, UTF-8 with BOM, UTF-16, Windows-1252)
   Everything runs in the browser (built-in unzip + XML parser), so it works in every run mode. */
'use strict';

/* ---- zip: find one file inside the archive ---- */
async function zipEntry(buf, wanted) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let i = u8.length - 22; const stop = Math.max(0, u8.length - 22 - 65535);
  while (i >= stop && dv.getUint32(i, true) !== 0x06054b50) i--;
  if (i < stop) throw new Error('This file is damaged or is not a Word (.docx) document.');
  const count = dv.getUint16(i + 10, true); let p = dv.getUint32(i + 16, true);
  const dec = new TextDecoder(), found = [];
  for (let n = 0; n < count && p + 46 <= u8.length && dv.getUint32(p, true) === 0x02014b50; n++) {
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true),
      nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    found.push({ name, flags, method, csize, off });
    p += 46 + nlen + elen + clen;
  }
  const e = found.find(f => wanted(f.name)); if (!e) return null;
  if (e.flags & 1) throw new Error('This document is password protected. Open it in Word, remove the password, save it, and import it again.');
  const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true), data = u8.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new Error('This document uses an unsupported compression. Save it again from Word as .docx.');
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}

/* ---- Word document -> paragraphs ---- */
async function readDocx(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length > 8 && u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0)
    throw new Error('This is an old Word file (.doc) or a password-protected file. Open it in Word and use File > Save As > “Word Document (.docx)”, then import that file.');
  if (!(u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B)) throw new Error('This file is not a Word (.docx) document. If it is a text file, give it the extension .txt.');
  const xmlBytes = await zipEntry(buf, n => n === 'word/document.xml') || await zipEntry(buf, n => /^word\/document[^/]*\.xml$/.test(n));
  if (!xmlBytes) throw new Error('No text was found in this file. Is it really a Word (.docx) document?');
  const doc = new DOMParser().parseFromString(new TextDecoder('utf-8').decode(xmlBytes), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The text inside this document could not be read. Save it again from Word as .docx.');

  // Word styles that are headings (by their id; Word writes "Title", "Heading1", "Heading2", "Subtitle" ... also in other languages' templates as ids)
  const kindOf = id => { const s = (id || '').toLowerCase().replace(/[\s_-]/g, ''); return s === 'title' ? 'title' : /^(heading\d|subtitle|kop\d|titre\d|ueberschrift\d|überschrift\d|titulo\d|título\d)/.test(s) ? 'heading' : 'text'; };
  const out = [];
  const textOf = node => {
    let t = '';
    (function walk(n) {
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType !== 1) continue;
        const ln = c.localName;
        if (ln === 'Fallback' || ln === 'delText' || ln === 'instrText' || ln === 'pPr' || ln === 'rPr' || ln === 'del' || ln === 'moveFrom') continue;   // not shown text: old versions, field codes, formatting
        if (ln === 't') t += c.textContent;
        else if (ln === 'tab') t += ' ';
        else if (ln === 'br' || ln === 'cr') t += ' ';
        else if (ln === 'noBreakHyphen') t += '-';
        else if (ln === 'softHyphen') { /* invisible */ }
        else if (ln === 'sym') { /* symbol font characters cannot be translated */ }
        else if (ln === 'p') { /* a paragraph inside a text box inside this paragraph: handled on its own below */ }
        else walk(c);
      }
    })(node);
    return t.replace(/[\u00A0\u2007\u202F]/g, ' ').replace(/\s+/g, ' ').trim();
  };
  const body = doc.getElementsByTagName('w:body')[0] || doc.documentElement;
  (function paragraphs(n) {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1) continue;
      const ln = c.localName;
      if (ln === 'Fallback' || ln === 'pPr') continue;
      if (ln === 'p') {
        const ps = [...c.childNodes].find(x => x.localName === 'pPr'), st = ps && [...ps.childNodes].find(x => x.localName === 'pStyle');
        const text = textOf(c); if (text) out.push({ text, kind: kindOf(st && st.getAttribute('w:val')) });
        // text boxes live inside a paragraph: read their paragraphs after it
        [...c.getElementsByTagName('w:txbxContent')].forEach(tb => { for (let a = tb.parentNode; a && a !== c; a = a.parentNode) if (a.localName === 'Fallback') return; paragraphs(tb); });
      } else paragraphs(c);   // tables (rows, cells), content controls, sections ...
    }
  })(body);
  if (!out.length) throw new Error('No text was found in this document. (If it only contains pictures or scanned pages, the text cannot be imported.)');
  return out;
}

/* ---- plain text with the right encoding ---- */
function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) return new TextDecoder('utf-8').decode(u8.subarray(3));
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8.subarray(2));
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
  // UTF-16 without a BOM: every second byte is zero
  let z = 0, zo = 0; const n = Math.min(u8.length, 400);
  for (let i = 0; i < n; i++) if (u8[i] === 0) (i % 2 ? zo++ : z++);
  if (n > 8 && zo > n / 4 && z < n / 20) return new TextDecoder('utf-16le').decode(u8);
  if (n > 8 && z > n / 4 && zo < n / 20) return new TextDecoder('utf-16be').decode(u8);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
  catch { return new TextDecoder('windows-1252').decode(u8); }   // files saved as "ANSI" by Notepad / old programs
}
