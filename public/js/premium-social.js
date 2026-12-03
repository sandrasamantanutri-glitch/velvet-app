// Reações e comentários nos cards Premium
(function () {
  const EMOJI = { coracao: "❤️", fogo: "🔥", joia: "👍" };
  const ERROS = ["contato_proibido", "texto_invalido", "muitas_tentativas", "sem_acesso"];

  function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto; // nunca innerHTML com texto de usuário
    return e;
  }

  function botao(classe, texto, acao) {
    const b = el("button", classe, texto);
    b.type = "button";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try { await acao(); } finally { b.disabled = false; }
    });
    return b;
  }

  async function api(caminho, method = "GET", body) {
    try {
      const res = await fetch("/api/premium-social/" + caminho, {
        method,
        headers: {
          Authorization: "Bearer " + localStorage.getItem("token"),
          ...(body ? { "Content-Type": "application/json" } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, data };
    } catch {
      return { ok: false, data: {} };
    }
  }

  function avisar(data) {
    alert(t("premium_social." + (ERROS.includes(data.error) ? data.error : "erro")));
  }

  function montar(card, postId) {
    const caixa = el("div", "ps-caixa");
    card.querySelector(".premium-info")?.appendChild(caixa);

    async function enviar(caminho, method, body) {
      const r = await api(caminho, method, body);
      if (!r.ok) { avisar(r.data); return false; }
      await carregar();
      return true;
    }

    function formulario(valor, rotulo, aoEnviar, aoCancelar) {
      const form = el("form", "ps-form");
      const campo = el("textarea");
      campo.maxLength = 500;
      campo.rows = 1;
      campo.value = valor;
      campo.placeholder = t("premium_social.placeholder");
      const ok = el("button", "ps-enviar", rotulo);
      form.append(campo, ok);
      if (aoCancelar) form.append(botao("ps-link", t("premium_social.cancelar"), aoCancelar));
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!campo.value.trim() || ok.disabled) return;
        ok.disabled = true;
        await aoEnviar(campo.value);
        ok.disabled = false;
      });
      return form;
    }

    function comentario(c, estado) {
      const item = el("div", c.parent_id ? "ps-comentario ps-resposta" : "ps-comentario");
      const autor = c.meu
        ? t("premium_social.voce")
        : c.autor === "modelo" ? t("premium_social.criadora") : c.nome;
      const linha = el("p");
      linha.append(el("strong", "", autor + ": "), document.createTextNode(c.texto));
      if (c.editado_em) linha.append(el("small", "", " (" + t("premium_social.editado") + ")"));

      const acoes = el("div", "ps-acoes");
      const abrirForm = (form) => {
        item.querySelector(".ps-form")?.remove();
        item.append(form);
        form.querySelector("textarea").focus();
      };

      if (estado.papel === "modelo" && c.autor === "cliente") {
        acoes.append(botao("ps-link", t("premium_social.responder"), () =>
          abrirForm(formulario("", t("premium_social.enviar"),
            (texto) => enviar(postId + "/comentarios", "POST", { texto, parent_id: c.id }),
            carregar))));
      }
      if (c.meu && estado.pode_interagir) {
        acoes.append(botao("ps-link", t("premium_social.editar"), () =>
          abrirForm(formulario(c.texto, t("premium_social.salvar"),
            (texto) => enviar("comentarios/" + c.id, "PUT", { texto }),
            carregar))));
      }
      if (c.meu || estado.papel === "modelo") {
        acoes.append(botao("ps-link", t("premium_social.excluir"), async () => {
          if (confirm(t("premium_social.confirmar_excluir"))) {
            await enviar("comentarios/" + c.id, "DELETE");
          }
        }));
      }

      item.append(linha, acoes);
      return item;
    }

    function desenhar(estado) {
      caixa.textContent = "";
      const reacoes = el("div", "ps-reacoes");

      if (estado.papel === "cliente") {
        Object.entries(EMOJI).forEach(([tipo, emoji]) => {
          const ativa = estado.minha_reacao === tipo;
          const b = botao(ativa ? "ps-reacao ativa" : "ps-reacao", emoji,
            () => enviar(postId + "/reacao", "POST", { tipo }));
          b.setAttribute("aria-pressed", String(ativa));
          b.setAttribute("aria-label", t("premium_social.reagir_" + tipo));
          if (!estado.pode_interagir) b.disabled = true;
          reacoes.append(b);
        });
      } else {
        // A modelo vê a contagem; passar o mouse ou tocar mostra quem reagiu
        Object.entries(EMOJI).forEach(([tipo, emoji]) => {
          const nomes = estado.reacoes.filter((r) => r.tipo === tipo).map((r) => r.nome);
          const b = botao("ps-reacao", emoji + " " + nomes.length, () => {
            if (nomes.length) alert(emoji + " " + nomes.join(", "));
          });
          b.title = nomes.join(", ");
          reacoes.append(b);
        });
      }
      caixa.append(reacoes);

      // respostas logo abaixo do comentário respondido
      estado.comentarios.filter((c) => !c.parent_id).forEach((c) => {
        caixa.append(comentario(c, estado));
        estado.comentarios
          .filter((r) => Number(r.parent_id) === Number(c.id))
          .forEach((r) => caixa.append(comentario(r, estado)));
      });

      if (estado.papel === "cliente") {
        if (estado.pode_interagir) {
          caixa.append(formulario("", t("premium_social.enviar"),
            (texto) => enviar(postId + "/comentarios", "POST", { texto })));
          caixa.append(el("small", "ps-nota", t("premium_social.privado")));
        } else {
          caixa.append(el("small", "ps-nota", t("premium_social.vip_necessario")));
        }
      }
    }

    async function carregar() {
      const r = await api(String(postId));
      if (r.ok) desenhar(r.data);
      else caixa.textContent = "";
    }

    carregar();
  }

  window.PremiumSocial = { montar };
})();
