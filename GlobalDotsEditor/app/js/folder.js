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
    await Local.ensureRW();
    const parts = path.split('/'), name = parts.pop(); const d = await Local.dir(parts.join('/'), true);
    for (let attempt = 0; ; attempt++) {   // a file that is busy for a moment (antivirus, sync client, a colleague saving) is retried
      try { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); return; }
      catch (e) { if (attempt < 2 && (e.name === 'InvalidStateError' || e.name === 'NoModificationAllowedError')) { await new Promise(r => setTimeout(r, 500)); continue; } throw e; }
    }
  },
  async list(path) { const out = []; try { const d = await Local.dir(path); for await (const [name, h] of d.entries()) out.push({ name, h }); } catch (e) { if (e.name !== 'NotFoundError') throw e; } return out; },

  /* ---- connect ---- */
  async use(h) {
    Local.root = h;
    for (const p of ['data', 'data/knowledge']) await Local.dir(p, true);
    try { const f = await Local.getFile('data/MEPSBraille.ttf'); if (f) { const fbuf = await f.arrayBuffer(), ff = new FontFace('MEPSBraille', fbuf); await ff.load(); document.fonts.add(ff); Local.fontOk = true; Local.fontBuf = fbuf; } } catch { }
  },
  /* the folder you chose holds the CATEGORIES (Watchtower, Awake, MWB…); each project is a subfolder of a category:
       <chosen folder>\<category>\<project>\<project>.json  +  <project>.brl  (+ <project>.txt when you export) */
  cat: '',
  HIDDEN: ['data', 'projects'],   // 'data' = dictionary, styles, knowledge; 'Projects' = the older layout
  isCat(name, h) { return h.kind === 'directory' && !name.startsWith('.') && !name.startsWith('_') && !Local.HIDDEN.includes(name.toLowerCase()); },
  projRel(cat) { const c = cat != null && cat !== '' ? cat : Local.cat; if (!c) { const e = new Error('Choose a category first (the folder button at the top).'); e.name = 'NoCategory'; throw e; } return Local.safe(c); },

  /* plain-language reason for a file-system error */
  explain(e) {
    const n = e && e.name, m = (e && e.message) || String(e), where = Local.root ? '“' + Local.root.name + '”' : 'the folder';
    if (n === 'NotAllowedError' || n === 'SecurityError') return `The browser no longer allows this page to write in ${where}. (Browsers forget this permission after a while, or when the folder is protected.)\n\nClick “Allow access again”. If that does not help, choose another folder.`;
    if (n === 'NotFoundError') return `${where} cannot be found. It may have been moved, renamed or deleted, or the network drive is not connected.\n\nReconnect the drive, or choose another folder.`;
    if (n === 'NoModificationAllowedError' || n === 'InvalidStateError') return `A file in ${where} is locked or read-only (for example it is open in another program, or you have no “Modify” permission on the shared folder).\n\nClose it in the other program or ask for Modify permission, then try again.`;
    if (n === 'QuotaExceededError') return `There is not enough free space for ${where}.`;
    return m + (n ? '  (' + n + ')' : '');
  },
  /* may we write? If the browser has taken the permission back, ask for it again (works right after a click) */
  async ensureRW() {
    if (!Local.root || !Local.root.queryPermission) return;
    let st = await Local.root.queryPermission({ mode: 'readwrite' });
    if (st !== 'granted') { try { st = await Local.root.requestPermission({ mode: 'readwrite' }); } catch { } }
    if (st !== 'granted') { const e = new Error('permission'); e.name = 'NotAllowedError'; throw e; }
  },
  async regrant() { try { return (await Local.root.requestPermission({ mode: 'readwrite' })) === 'granted'; } catch { return false; } },

  async docxText(buf) { return (await readDocx(buf)).map(x => x.text).join('\n'); },

  async download(name, kind) {
    const f = await Local.getFile(`${Local.projRel()}/${Local.safe(name)}/${Local.safe(name)}.${kind}`); if (!f) throw new Error('File not found');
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
            shared: true, isLocal: false, folderMode: true, user: '', machine: Local.root.name, userFolder: Local.root.name + (Local.cat ? '\\' + Local.cat : '') }));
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
        case '/api/categories': {
          if (post) { const n = Local.safe(q.get('name')); if (Local.HIDDEN.includes(n.toLowerCase())) throw new Error('“' + n + '” is reserved. Choose another name.'); await Local.ensureRW(); await Local.dir(n, true); return R('{"ok":true}'); }
          const items = (await Local.list('')).filter(x => Local.isCat(x.name, x.h)).map(x => x.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
          return R(JSON.stringify(items));
        }
        case '/api/projects': {
          const items = [], base = Local.projRel(q.get('cat'));
          for (const { name, h } of await Local.list(base)) {
            if (h.kind !== 'directory') continue;
            try {
              let pj = null; for (const fn of [name + '.json', 'project.json']) { try { pj = await (await h.getFileHandle(fn)).getFile(); break; } catch { } }
              if (!pj) continue; let brl = false; try { await h.getFileHandle(name + '.brl'); brl = true; } catch { }
              items.push({ name, modified: new Date(pj.lastModified).toISOString().slice(0, 19), hasBrl: brl });
            } catch { }
          }
          return R(JSON.stringify(items));
        }
        case '/api/project': {
          const nm = Local.safe(q.get('name')), dir = `${Local.projRel(q.get('cat'))}/${nm}`;
          if (post) {   // saving writes the project file AND the braille file, named like the project folder
            const j = JSON.parse(await bodyText()), brl = j._brl; delete j._brl;
            await Local.write(`${dir}/${nm}.json`, JSON.stringify(j));
            if (brl != null) await Local.write(`${dir}/${nm}.brl`, Uint8Array.from(String(brl), c => c.charCodeAt(0) & 255));
            return R('{"ok":true}');
          }
          const t = (await Local.readText(`${dir}/${nm}.json`)) ?? (await Local.readText(`${dir}/project.json`)); return t == null ? R('Not found', 404, TXT) : R(t);
        }
        case '/api/export': {
          const name = Local.safe(q.get('name')), j = JSON.parse(await bodyText()), base = `${Local.projRel(q.get('cat'))}/${name}`;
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
    } catch (e) { return R(e && e.name === 'NoCategory' ? e.message : Local.explain(e), 500, TXT); }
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
    pick.onclick = async () => { try { await done(await showDirectoryPicker({ id: 'gd-shared', mode: 'readwrite' })); } catch (e) { if (e.name !== 'AbortError') msg.textContent = (e.name === 'SecurityError' || /system files|not allowed/i.test(e.message)) ? 'The browser does not allow this folder (for example Desktop, Documents, Downloads, your user folder or a whole drive). Create a sub-folder there, such as “Global Dots”, and choose that one.' : e.message; } };
    d.showModal(); (saved ? again : pick).focus();
  });
}
