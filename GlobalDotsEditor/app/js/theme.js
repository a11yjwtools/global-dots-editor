/* Light / dark / automatic. Shared by the editor and the preview window (same browser storage). */
(function () {
  const get = () => { try { return localStorage.getItem('gdTheme') || 'auto'; } catch { return 'auto'; } };
  const apply = () => { const t = get(), r = document.documentElement; if (t === 'light' || t === 'dark') r.setAttribute('data-theme', t); else r.removeAttribute('data-theme'); };
  window.gdTheme = { get, set(t) { try { localStorage.setItem('gdTheme', t); } catch { } apply(); } };
  apply(); window.addEventListener('storage', e => { if (e.key === 'gdTheme') apply(); });
})();
