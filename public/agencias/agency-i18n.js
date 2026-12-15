// Tradução do painel das agências (PT / ES / EN).
// O painel é escrito em português; este script troca os textos já exibidos (e os que
// forem aparecendo) usando o dicionário em agency-i18n-dict.js. Sem entrada no dicionário,
// o texto fica em português. O idioma escolhido fica em localStorage "idioma" (o mesmo do site).
(function () {
  const LANGS = { pt: 'Português', es: 'Español', en: 'English' };
  const DICT = window.AGENCY_I18N_DICT || {};
  const ATTRS = ['placeholder', 'title', 'alt', 'aria-label'];
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'NOSCRIPT']);

  let lang = localStorage.getItem('idioma');
  if (!LANGS[lang]) lang = 'pt';

  // chaves terminadas em ":" servem de prefixo (ex.: "Erro ao carregar: HTTP 500")
  const PREFIXOS = Object.keys(DICT).filter(k => k.endsWith(':') && k.length > 3).sort((a, b) => b.length - a.length);

  const NUM = /\d+(?:[.,]\d+)*/g;

  function lookup(core) {
    let e = DICT[core];
    if (e && e[lang]) return e[lang];

    // números viram "#": "Ganhos do Mês (50%)" -> "Ganhos do Mês (#%)"
    const nums = core.match(NUM);
    if (nums) {
      e = DICT[core.replace(NUM, '#')];
      if (e && e[lang]) {
        let i = 0;
        return e[lang].replace(/#/g, () => (i < nums.length ? nums[i++] : '#'));
      }
    }

    for (const p of PREFIXOS) {
      if (core.startsWith(p + ' ') || core.startsWith(p)) {
        const t = DICT[p][lang];
        if (t) return t + core.slice(p.length);
      }
    }
    return null;
  }

  function traduzir(texto) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(texto);
    if (!m[2]) return texto;
    const t = lookup(m[2]);
    return t == null ? texto : m[1] + t + m[3];
  }

  const textos = new WeakMap(); // nó de texto -> { orig, shown }
  const atributos = new WeakMap(); // elemento -> { attr: { orig, shown } }

  function ignorado(el) {
    for (let n = el; n; n = n.parentElement) {
      if (SKIP_TAGS.has(n.tagName) || (n.hasAttribute && n.hasAttribute('data-no-i18n'))) return true;
    }
    return false;
  }

  function aplicarTexto(node) {
    if (!node.parentElement || ignorado(node.parentElement)) return;
    let reg = textos.get(node);
    if (reg && node.nodeValue === reg.shown) {
      // já está como exibimos; só reaplica se o idioma mudou
      const novo = lang === 'pt' ? reg.orig : traduzir(reg.orig);
      if (novo !== reg.shown) { node.nodeValue = novo; reg.shown = novo; }
      return;
    }
    // texto novo (ou alterado pelo painel): esse é o original
    const orig = node.nodeValue;
    const shown = lang === 'pt' ? orig : traduzir(orig);
    reg = { orig, shown };
    textos.set(node, reg);
    if (shown !== orig) node.nodeValue = shown;
  }

  function aplicarAtributos(el) {
    if (ignorado(el)) return;
    let regs = atributos.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const atual = el.getAttribute(a);
      const reg = regs && regs[a];
      if (reg && atual === reg.shown) {
        const novo = lang === 'pt' ? reg.orig : traduzir(reg.orig);
        if (novo !== reg.shown) { el.setAttribute(a, novo); reg.shown = novo; }
        continue;
      }
      const shown = lang === 'pt' ? atual : traduzir(atual);
      if (!regs) { regs = {}; atributos.set(el, regs); }
      regs[a] = { orig: atual, shown };
      if (shown !== atual) el.setAttribute(a, shown);
    }
  }

  function varrer(raiz) {
    if (raiz.nodeType === 3) return aplicarTexto(raiz);
    if (raiz.nodeType !== 1) return;
    if (ignorado(raiz)) return;
    aplicarAtributos(raiz);
    const w = document.createTreeWalker(raiz, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) aplicarTexto(n);
      else if (!ignorado(n)) aplicarAtributos(n);
    }
  }

  let pendentes = new Set();
  let agendado = false;
  function agendar(node) {
    pendentes.add(node);
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(() => {
      agendado = false;
      const lista = pendentes;
      pendentes = new Set();
      obs.disconnect();
      lista.forEach(n => { if (n.isConnected) varrer(n); });
      observar();
    });
  }

  const obs = new MutationObserver(muts => {
    for (const m of muts) {
      if (m.type === 'childList') m.addedNodes.forEach(n => agendar(n));
      else if (m.type === 'characterData') agendar(m.target);
      else if (m.type === 'attributes') agendar(m.target);
    }
  });
  function observar() {
    obs.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS
    });
  }

  function definirIdioma(novo) {
    if (!LANGS[novo]) return;
    lang = novo;
    localStorage.setItem('idioma', novo);
    document.documentElement.lang = novo === 'pt' ? 'pt-BR' : novo;
    obs.disconnect();
    varrer(document.body);
    observar();
    const sel = document.getElementById('langSelect');
    if (sel) sel.value = novo;
    window.dispatchEvent(new CustomEvent('agency-lang', { detail: novo }));
  }

  function criarSeletor() {
    if (document.getElementById('langSelect')) return;
    const sel = document.createElement('select');
    sel.id = 'langSelect';
    sel.setAttribute('data-no-i18n', '');
    sel.setAttribute('aria-label', 'Idioma / Language');
    sel.className = 'lang-select';
    sel.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    sel.value = lang;
    sel.addEventListener('change', () => definirIdioma(sel.value));
    const alvo = document.querySelector('.topbar-right');
    if (alvo) { alvo.insertBefore(sel, alvo.firstChild); return; }
    // página de login: canto superior direito
    sel.classList.add('lang-select-float');
    document.body.appendChild(sel);
  }

  window.AgencyI18n = { setLang: definirIdioma, getLang: () => lang, t: traduzir };

  function iniciar() {
    criarSeletor();
    document.documentElement.lang = lang === 'pt' ? 'pt-BR' : lang;
    if (lang !== 'pt') varrer(document.body);
    observar();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
