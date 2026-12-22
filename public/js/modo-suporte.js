// ===========================
// MODO SUPORTE — admin dentro do perfil de uma modelo
// 1. /suporte-modelo.html#<token> guarda a sessão e abre o perfil
// 2. nas outras páginas (carregado por header.js) mostra a etiqueta "Modo suporte"
// Os bloqueios são feitos no servidor (middleware/modoSuporte.js).
// ===========================
(() => {
  function lerDados(token) {
    try {
      const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const dados = JSON.parse(atob(base64));
      return dados.imp_admin && dados.imp_modelo ? dados : null;
    } catch (_) {
      return null;
    }
  }

  // Apaga a sessão guardada, para não misturar dados de dois perfis
  function limparSessao() {
    ["token", "role", "nome", "modelo_id", "cliente_id", "avatar", "avatar_url", "chat_cliente_ativo",
     "redirect_after_auth", "post_login_action", "post_register_action"]
      .forEach(chave => localStorage.removeItem(chave));
    sessionStorage.removeItem("chatter_sessao");
  }

  if (location.pathname.startsWith("/suporte-modelo")) {
    const token = location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
    const dados = lerDados(token);
    if (!dados) {
      document.getElementById("aviso").textContent = "Acesso inválido. Abra de novo pelo painel do admin.";
      return;
    }
    limparSessao();
    localStorage.setItem("token", token);
    localStorage.setItem("role", "modelo");
    localStorage.setItem("modelo_id", dados.imp_modelo);
    localStorage.setItem("ageConfirmed", "true");
    location.replace("/perfil.html?id=" + dados.imp_modelo);
    return;
  }

  const tokenDaPagina = localStorage.getItem("token");
  const dados = lerDados(tokenDaPagina || "");
  if (!dados) return;

  function sair() {
    // outra aba pode já ter aberto outro perfil: só apaga a sessão desta
    if (localStorage.getItem("token") === tokenDaPagina) limparSessao();
    window.close();
    location.href = "/index.html"; // se o navegador não deixar fechar a aba
  }

  const caixa = document.createElement("div");
  caixa.style.cssText = "position:fixed;left:0;top:50%;transform:translateY(-50%);z-index:2147483647;display:flex;align-items:center;font:600 12px sans-serif";

  const etiqueta = document.createElement("button");
  etiqueta.type = "button";
  etiqueta.textContent = "Modo suporte";
  etiqueta.style.cssText = "writing-mode:vertical-rl;background:#f59e0b;color:#000;border:0;border-radius:0 8px 8px 0;padding:10px 4px;cursor:pointer;font:inherit";

  const menu = document.createElement("div");
  menu.hidden = true;
  menu.style.cssText = "background:#fff;color:#111;border:2px solid #f59e0b;border-radius:8px;padding:12px;margin-left:6px;box-shadow:0 4px 16px rgba(0,0,0,.25)";

  const titulo = document.createElement("div");
  menu.appendChild(titulo);

  const estiloItem = "display:block;margin-top:10px;color:#7B2CFF;background:none;border:0;padding:0;cursor:pointer;font:inherit;text-decoration:none";
  [["Chat", "/chat-agency.html"], ["Perfil", "/perfil.html?id=" + dados.imp_modelo]].forEach(([texto, url]) => {
    const link = document.createElement("a");
    link.textContent = texto;
    link.href = url;
    link.style.cssText = estiloItem;
    menu.appendChild(link);
  });
  const botaoSair = document.createElement("button");
  botaoSair.type = "button";
  botaoSair.textContent = "Sair do modo suporte";
  botaoSair.style.cssText = estiloItem;
  botaoSair.onclick = sair;
  menu.appendChild(botaoSair);

  etiqueta.onclick = () => {
    const fim = new Date(dados.exp * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    titulo.textContent = `${localStorage.getItem("nome") || "Modelo #" + dados.imp_modelo} — até ${fim}`;
    menu.hidden = !menu.hidden;
  };

  caixa.append(etiqueta, menu);
  document.body.appendChild(caixa);

  function expirou() {
    alert("O modo suporte expirou. Entre de novo pelo painel do admin.");
    sair();
  }
  setTimeout(expirou, Math.max(0, dados.exp * 1000 - Date.now()));
})();
