/* Global Dots Editor - "shared folder" mode (no server).
   The page is opened from a web link; the user picks the shared network folder once (Edge/Chrome) and the page
   reads/writes the files there directly. It answers the same /api/... calls the optional server answers,
   with the same folder layout:   <share>\data\...   <share>\Projects\<name>\<project>\... */
'use strict';
let FOLDER = false;

const Local = {
  root: null,
  EXT: ['.txt', '.md', '.csv', '.json', '.brl'],

  /* ---- remember the chosen folder between visits (IndexedDB) ---- */
  idb() { return new Promise((res, rej) => { const r = indexedDB.open('gd-folder', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async kvGet(k) { try { const db = await Local.idb(); return await new Promise((res, rej) => { const t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); }); } catch { return null; } },
  async kvSet(k, v) { try { const db = await Local.idb(); await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); t.onsuccess = res; t.onerror = () => rej(t.error); }); } catch { } },
  pref(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } },
  setPref(k, v) { try { localStorage.setItem(k, v); } catch { } },

  /* ---- files ---- */
  safe(n) { const s = String(n == null ? '' : n).replace(/[\\/:*?"<>|]/g, '_').trim().replace(/\.+$/, ''); if (!s || s === '..') throw new Error('Invalid name'); return s; },
  async dir(path, create) { let h = Local.root; for (const p of path.split('/').filter(Boolean)) h = await h.getDirectoryHandle(p, { create: !!create }); return h; },
  async getFile(path) {
    try { const parts = path.split('/'), name = parts.pop(); const d = await Local.dir(parts.join('/')); return await (await d.getFileHandle(name)).getFile(); }
    catch (e) { if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') return null; throw e; }
  },
  async readText(path) { const f = await Local.getFile(path); return f ? await f.text() : null; },
  async write(path, data) {   // createWritable() swaps the file in only when closed, so a reader never sees half a file
    const parts = path.split('/'), name = parts.pop(); const d = await Local.dir(parts.join('/'), true);
    const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close();
  },
  async list(path) { const out = []; try { const d = await Local.dir(path); for await (const [name, h] of d.entries()) out.push({ name, h }); } catch (e) { if (e.name !== 'NotFoundError') throw e; } return out; },

  /* ---- connect ---- */
  async use(h) {
    Local.root = h;
    for (const p of ['data', 'data/knowledge', 'Projects']) await Local.dir(p, true);
    try { const f = await Local.getFile('data/MEPSBraille.ttf'); if (f) { const fbuf = await f.arrayBuffer(), ff = new FontFace('MEPSBraille', fbuf); await ff.load(); document.fonts.add(ff); Local.fontOk = true; Local.fontBuf = fbuf; } } catch { }
  },
  userRel() { return 'Projects/' + Local.safe(GD_USER || 'user'); },

  async docxText(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf); let i = u8.length - 22;
    while (i >= 0 && dv.getUint32(i, true) !== 0x06054b50) i--; if (i < 0) throw new Error('This is not a valid .docx file');
    const cnt = dv.getUint16(i + 10, true); let p = dv.getUint32(i + 16, true);
    for (let n = 0; n < cnt && dv.getUint32(p, true) === 0x02014b50; n++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      if (new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen)) === 'word/document.xml') {
        const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), data = u8.subarray(start, start + csize);
        const xmlBytes = method === 0 ? data : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
        let x = new TextDecoder().decode(xmlBytes).replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<[^>]+>/g, '');
        x = x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
        return x.replace(/\n{3,}/g, '\n\n').trim();
      }
      p += 46 + nlen + elen + clen;
    }
    throw new Error('No text found in this .docx file');
  },

  async download(name, kind) {
    const f = await Local.getFile(`${Local.userRel()}/${Local.safe(name)}/${Local.safe(name)}.${kind}`); if (!f) throw new Error('File not found');
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name + '.' + kind; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  },

  /* ---- the /api/... calls ---- */
  async req(path, opt = {}) {
    const R = (body, status = 200, type = 'application/json; charset=utf-8') => new Response(body, { status, headers: { 'Content-Type': type } });
    const TXT = 'text/plain; charset=utf-8';
    if (!Local.root) return R('The shared folder is not connected. Reload the page.', 503, TXT);
    const u = new URL(path, location.href), q = u.searchParams, post = (opt.method || 'GET') === 'POST';
    const bodyText = async () => typeof opt.body === 'string' ? opt.body : await new Response(opt.body).text();
    try {
      switch (u.pathname) {
        case '/api/settings': {
          if (post) { const j = JSON.parse(await bodyText()); if (j.ollamaUrl != null) Local.setPref('gdOllamaUrl', j.ollamaUrl); if (j.ollamaModel != null) Local.setPref('gdOllamaModel', j.ollamaModel); }
          return R(JSON.stringify({ projectsDir: 'Projects', ollamaUrl: Local.pref('gdOllamaUrl', 'http://localhost:11434'), ollamaModel: Local.pref('gdOllamaModel', ''), perUser: 'true',
            shared: true, isLocal: false, folderMode: true, user: GD_USER, machine: Local.root.name, userFolder: Local.root.name + '\\' + Local.userRel().replace('/', '\\') }));
        }
        case '/api/rules': {
          if (post) { await Local.write('data/rules.txt', await bodyText()); return R('{"ok":true}'); }
          const t = await Local.readText('data/rules.txt');
          return R(t == null ? '' : t, 200, TXT);   // a missing rules.txt = empty dictionary; run "Prepare Shared Folder.ps1" once
        }
        case '/api/custom': {
          if (post) { await Local.write('data/custom_rules.txt', await bodyText()); return R('{"ok":true}'); }
          return R((await Local.readText('data/custom_rules.txt')) || '', 200, TXT);
        }
        case '/api/custom/append': {   // read -> add the one line -> write, so other people's new signs are kept
          const line = (await bodyText()).trim(); let cur = (await Local.readText('data/custom_rules.txt')) || '';
          if (line && !cur.split(/\r?\n/).includes(line)) { cur = (cur.trimEnd() + '\n' + line).trim() + '\n'; await Local.write('data/custom_rules.txt', cur); }
          return R(cur, 200, TXT);
        }
        case '/api/styles': case '/api/model': {
          const f = 'data/' + u.pathname.slice(5) + '.json';
          if (post) { await Local.write(f, await bodyText()); return R('{"ok":true}'); }
          return R((await Local.readText(f)) || 'null');
        }
        case '/api/projects': {
          const items = [];
          for (const { name, h } of await Local.list(Local.userRel())) {
            if (h.kind !== 'directory') continue;
            try { const pj = await (await h.getFileHandle('project.json')).getFile(); let brl = false; try { await h.getFileHandle(name + '.brl'); brl = true; } catch { }
              items.push({ name, modified: new Date(pj.lastModified).toISOString().slice(0, 19), hasBrl: brl }); } catch { }
          }
          return R(JSON.stringify(items));
        }
        case '/api/project': {
          const f = `${Local.userRel()}/${Local.safe(q.get('name'))}/project.json`;
          if (post) { await Local.write(f, await bodyText()); return R('{"ok":true}'); }
          const t = await Local.readText(f); return t == null ? R('Not found', 404, TXT) : R(t);
        }
        case '/api/export': {
          const name = Local.safe(q.get('name')), j = JSON.parse(await bodyText()), base = `${Local.userRel()}/${name}`;
          await Local.write(`${base}/${name}.brl`, Uint8Array.from(String(j.brl), c => c.charCodeAt(0) & 255));
          await Local.write(`${base}/${name}.txt`, '﻿' + String(j.source));
          const shown = Local.root.name + '\\' + base.replace(/\//g, '\\');
          return R(JSON.stringify({ folder: shown, brl: shown + '\\' + name + '.brl', txt: shown + '\\' + name + '.txt' }));
        }
        case '/api/open-folder': case '/api/quit': return R('{"ok":true}');

        case '/api/knowledge': {
          const items = [];
          for (const { name, h } of (await Local.list('data/knowledge')).sort((a, b) => a.name.localeCompare(b.name))) {
            if (h.kind !== 'file' || !Local.EXT.some(e => name.toLowerCase().endsWith(e))) continue;
            const f = await h.getFile(); items.push({ name, size: f.size, modified: new Date(f.lastModified).toISOString().slice(0, 19), text: await f.text() });
          }
          return R(JSON.stringify(items));
        }
        case '/api/knowledge/upload': {
          let name = Local.safe(q.get('name')); const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase(); let data = opt.body;
          if (ext === '.docx') { data = await Local.docxText(await new Response(opt.body).arrayBuffer()); name = name.replace(/\.docx$/i, '') + '.txt'; }
          else if (ext === '.pdf' || ext === '.doc') return R('PDF and old .doc files cannot be read. Save/export them as .docx or .txt first.', 400, TXT);
          else if (!Local.EXT.includes(ext)) name += '.txt';
          const size = typeof data === 'string' ? data.length : data.size;
          if (size > 20 * 1048576) return R('File is too large (max 20 MB).', 413, TXT);
          await Local.write('data/knowledge/' + name, data); return R(JSON.stringify({ ok: true, name, size }));
        }
        case '/api/knowledge/delete': {   // keep a copy in _deleted so a mistake can be undone
          const name = Local.safe(q.get('name')), f = await Local.getFile('data/knowledge/' + name);
          if (f) { const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14); await Local.write('data/knowledge/_deleted/' + ts + '_' + name, f); await (await Local.dir('data/knowledge')).removeEntry(name); }
          return R('{"ok":true}');
        }

        case '/api/ollama/tags': case '/api/ollama/generate': {
          const base = Local.pref('gdOllamaUrl', 'http://localhost:11434').replace(/\/+$/, '');
          try {
            const r = u.pathname.endsWith('tags') ? await fetch(base + '/api/tags') : await fetch(base + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await bodyText() });
            return R(await r.text(), r.status);
          } catch (e) { return R(JSON.stringify({ error: 'Ollama is not reachable from this page. Start Ollama on your PC, and allow this site: set the environment variable OLLAMA_ORIGINS=' + location.origin + ' and restart Ollama.' }), 502); }
        }
        default: return R('Unknown API', 404, TXT);
      }
    } catch (e) { return R(String(e && e.message || e), 500, TXT); }
  }
};

/* Is there a Global Dots server behind this page (team server / launcher)? If not, use the shared folder. */
async function probeServer() {
  if (location.protocol === 'file:') return false;
  try { const c = new AbortController(), t = setTimeout(() => c.abort(), 3000); const r = await fetch('/api/settings', { signal: c.signal }); clearTimeout(t); if (!r.ok) return false; const j = await r.json(); return !!j && 'projectsDir' in j; }
  catch { return false; }
}

/* Connect to the working folder.
   - First time ever: the user chooses the folder once (where the projects will be saved). It is remembered for good.
   - Every later visit: the remembered folder is used again, nothing is asked while the browser still allows access.
     After the browser has been restarted it may want one click / key press to allow access again: that is a single
     "Continue" button with the keyboard focus on it (choose "Allow on every visit" in the browser's own question and
     even that is no longer needed). The user only picks a different folder on purpose (Options > Change folder). */
async function connectFolder() {
  const d = document.getElementById('dlgConnect'), msg = document.getElementById('connMsg');
  if (!window.showDirectoryPicker) { document.body.innerHTML = '<p style="padding:30px;font:16px system-ui">This program needs <b>Microsoft Edge</b> or <b>Google Chrome</b> to open the shared folder. Please open this link there.</p>'; await new Promise(() => { }); }
  d.addEventListener('cancel', e => e.preventDefault());
  const saved = await Local.kvGet('root');
  try { if (saved && (await saved.queryPermission({ mode: 'readwrite' })) === 'granted') { await Local.use(saved); return; } } catch { }
  await new Promise(res => {
    const again = document.getElementById('connReuse'), pick = document.getElementById('connPick'), title = document.getElementById('connTitle'), text = document.getElementById('connText');
    const done = async h => { await Local.use(h); await Local.kvSet('root', h); d.close(); res(); };
    if (saved) {
      title.textContent = 'Welcome back';
      text.textContent = 'Continue working in your folder “' + saved.name + '”. Your browser may ask once to allow access: choose “Allow on every visit” and it will not ask again.';
      again.hidden = false; again.textContent = 'Continue in “' + saved.name + '”'; pick.textContent = 'Use a different folder…'; pick.className = '';
      again.onclick = async () => { try { if ((await saved.requestPermission({ mode: 'readwrite' })) === 'granted') await done(saved); else msg.textContent = 'Permission was not given.'; } catch (e) { msg.textContent = e.message; } };
    } else {
      title.textContent = 'Choose your working folder';
      text.textContent = 'Choose the folder where your projects will be saved (for example a shared team folder such as \\\\server\\share\\GlobalDots). The dictionary additions, styles and knowledge documents are kept there too. You choose it only once: the editor remembers it, and you can change it later in Options.';
      again.hidden = true; pick.textContent = 'Choose folder…'; pick.className = 'primary';
    }
    pick.onclick = async () => { try { await done(await showDirectoryPicker({ id: 'gd-shared', mode: 'readwrite' })); } catch (e) { if (e.name !== 'AbortError') msg.textContent = e.message; } };
    d.showModal(); (saved ? again : pick).focus();
  });
}
