// ===========================
// ATUALIZAÇÃO AUTOMÁTICA (chat-agency.html)
// Depois de uma publicação, recarrega a página quando quem atende está livre
// e reabre a mesma conversa. Carregar depois de chat-agency.js: usa socket,
// cliente_id e carregarChatNoPanel de lá.
// ===========================
(() => {
  const CHAVE_REABRIR = "chat_agency_reabrir";
  const CONSULTA_MS   = 60 * 1000;
  const TENTATIVA_MS  = 3 * 1000;
  const PARADO_MS     = 15 * 1000; // sem teclado, clique ou rolagem

  // janelas que usam a classe "hidden" quando fechadas
  const JANELAS = ["popupConteudos", "menuMensagem", "popupAnotacoesCliente", "modalMidia"];

  let versaoAberta  = null;
  let temNova       = false;
  let recarregando  = false;
  let ultimaAcao    = Date.now();

  const el = id => document.getElementById(id);

  ["keydown", "pointerdown", "input", "wheel", "touchstart"].forEach(evento => {
    document.addEventListener(evento, () => { ultimaAcao = Date.now(); }, { capture: true, passive: true });
  });

  async function versaoDoServidor() {
    try {
      const res = await fetch("/api/versao/chat-agency", { cache: "no-store" });
      if (!res.ok) return null;
      return (await res.json()).versao || null;
    } catch (_) {
      return null; // servidor reiniciando ou sem rede: tenta de novo depois
    }
  }

  async function consultar() {
    const versao = await versaoDoServidor();
    if (!versao) return;
    if (!versaoAberta) versaoAberta = versao;
    temNova = versao !== versaoAberta;
  }

  function estaLivre() {
    if (!socket.connected) return false;
    if (el("msgInput")?.value.trim()) return false;
    if (JANELAS.some(id => el(id) && !el(id).classList.contains("hidden"))) return false;
    if (el("avatarPreviewModal")) return false;
    // digitando código/PIN na identificação
    if (el("chatterTela") && !el("chatterTela").hidden &&
        (el("chatterCodigo")?.value || el("chatterPin")?.value)) return false;
    // com a aba em segundo plano não há ninguém no meio de uma ação
    return document.hidden || Date.now() - ultimaAcao >= PARADO_MS;
  }

  async function tentarRecarregar() {
    if (!temNova || recarregando || !estaLivre()) return;
    recarregando = true;
    // confirma que o servidor responde antes de sair da página, e que nada mudou enquanto isso
    const versao = await versaoDoServidor();
    if (!versao || versao === versaoAberta || !estaLivre()) {
      recarregando = false;
      return;
    }
    if (cliente_id) sessionStorage.setItem(CHAVE_REABRIR, String(cliente_id));
    location.reload();
  }

  // reabre a conversa que estava aberta antes de recarregar
  socket.on("connect", () => {
    const salvo = Number(sessionStorage.getItem(CHAVE_REABRIR));
    sessionStorage.removeItem(CHAVE_REABRIR);
    if (salvo && !cliente_id) carregarChatNoPanel(salvo);
    consultar(); // o socket reconecta logo depois de uma publicação
  });

  document.addEventListener("visibilitychange", () => { if (!document.hidden) consultar(); });
  setInterval(consultar, CONSULTA_MS);
  setInterval(tentarRecarregar, TENTATIVA_MS);
  consultar();
})();
