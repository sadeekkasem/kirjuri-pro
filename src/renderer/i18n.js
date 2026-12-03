// مترجم الواجهة: العربية هي الأصل، والفنلندية تُطبَّق على النصوص الظاهرة
(function () {
  const AR = /[؀-ۿ]/;
  const KEY = 'kj_ui_lang';
  let lang = 'ar';
  try { lang = localStorage.getItem(KEY) || 'ar'; } catch (_) {}
  let re = null, dict = null;

  function build() {
    dict = window.KJ_FI || {};
    const keys = Object.keys(dict).sort((a, b) => b.length - a.length)
      .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    re = new RegExp('(?<![\\u0600-\\u06FF_])(' + keys.join('|') + ')(?![\\u0600-\\u06FF_])', 'g');
  }
  function tr(s) {
    if (!s || !AR.test(s)) return s;
    if (!re) build();
    return s.replace(re, (m) => dict[m])
      .replace(/،/g, ',').replace(/؟/g, '?').replace(/؛/g, ';');
  }
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT_NO']);
  function skipped(el) {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      if (SKIP.has(e.tagName) || (e.classList && e.classList.contains('notr')) || e.isContentEditable) return true;
    }
    return false;
  }
  function apply(root) {
    if (lang !== 'fi' || !root) return;
    if (root.nodeType === 3) {
      if (!skipped(root.parentElement)) { const t = tr(root.nodeValue); if (t !== root.nodeValue) root.nodeValue = t; }
      return;
    }
    if (root.nodeType !== 1 || skipped(root)) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = []; let n;
    while ((n = w.nextNode())) if (AR.test(n.nodeValue)) nodes.push(n);
    for (const t of nodes) if (!skipped(t.parentElement)) { const v = tr(t.nodeValue); if (v !== t.nodeValue) t.nodeValue = v; }
    const els = [root, ...root.querySelectorAll('[placeholder],[title],[aria-label]')];
    for (const e of els) {
      if (!e.getAttribute) continue;
      for (const a of ['placeholder', 'title', 'aria-label']) {
        const v = e.getAttribute(a); if (v && AR.test(v)) e.setAttribute(a, tr(v));
      }
    }
  }
  let obs = null;
  function start() {
    document.documentElement.lang = lang === 'fi' ? 'fi' : 'ar';
    document.documentElement.dir = lang === 'fi' ? 'ltr' : 'rtl';
    document.body.classList.toggle('lang-fi', lang === 'fi');
    if (lang !== 'fi') return;
    apply(document.body);
    obs = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'characterData') apply(m.target);
        else if (m.type === 'attributes') apply(m.target);
        else m.addedNodes.forEach(apply);
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title'] });
  }
  window.KJ_I18N = {
    lang: () => lang,
    t: (s) => (lang === 'fi' ? tr(s) : s),
    set(l) { try { localStorage.setItem(KEY, l); } catch (_) {} location.reload(); },
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
