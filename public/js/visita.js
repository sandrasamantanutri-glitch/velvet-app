// Conta a visita ao perfil de quem ainda não tem sessão iniciada.
// Envia só um código aleatório, a modelo e a origem.
(function () {
  try {
    if (localStorage.getItem("token") || sessionStorage.getItem("token")) return;

    const params = new URLSearchParams(window.location.search);
    const modeloId = Number(params.get("modelo_id") || params.get("id"));
    if (!modeloId) return;

    let visitante = localStorage.getItem("velvet_visitante");
    if (!visitante) {
      visitante = window.crypto?.randomUUID
        ? window.crypto.randomUUID()
        : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 14);
      localStorage.setItem("velvet_visitante", visitante);
    }

    let origem = params.get("src") || params.get("utm_source");
    if (!origem && document.referrer) {
      const host = new URL(document.referrer).hostname;
      if (host !== window.location.hostname) origem = host;
    }

    // Navegação dentro do site mantém a origem com que a pessoa chegou
    if (origem) localStorage.setItem("velvet_visita_origem", origem);
    else origem = localStorage.getItem("velvet_visita_origem") || "direto";

    fetch("/api/visita", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visitante, modelo_id: modeloId, origem }),
      keepalive: true
    }).catch(() => {});
  } catch (e) {
    // contar visitas nunca pode atrapalhar o perfil
  }
})();
