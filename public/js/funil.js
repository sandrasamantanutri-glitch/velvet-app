// Funil de conversão, partilhado pelos painéis admin e agências.
(function () {
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const pct = (parte, todo) =>
    todo > 0 ? ` <small style="opacity:.65">(${(parte / todo * 100).toFixed(1).replace(".", ",")}%)</small>` : "";

  function tabela(titulo, primeira, linhas, medindo) {
    const corpo = linhas.length
      ? linhas.map((l) => `
          <tr>
            <td>${esc(l.nome)}</td>
            <td>${medindo ? l.visitantes : "—"}</td>
            <td>${medindo ? l.visitantes_cadastrados + pct(l.visitantes_cadastrados, l.visitantes) : "—"}</td>
            <td>${l.cadastros}</td>
            <td>${l.vips}${pct(l.vips, l.cadastros)}</td>
          </tr>`).join("")
      : `<tr><td colspan="5">Sem dados neste mês</td></tr>`;

    return `
      <div class="card" style="overflow-x:auto">
        <h3>${titulo}</h3>
        <table class="table">
          <thead><tr>
            <th>${primeira}</th><th>Visitantes</th><th>Visitantes que se cadastraram</th>
            <th>Cadastros</th><th>Viraram VIP</th>
          </tr></thead>
          <tbody>${corpo}</tbody>
        </table>
      </div>`;
  }

  window.renderFunil = function (container, dados) {
    const linhaTotal = { nome: "Total", ...dados.total };
    const aviso = dados.medindo
      ? "Visitantes: pessoas sem sessão iniciada que abriram um perfil (uma vez por perfil no mês). Contados a partir da ativação, em números aproximados."
      : "A contagem de visitantes ainda não está ativada no banco de dados. Cadastros e VIP já aparecem.";

    container.innerHTML =
      tabela("Funil de conversão por origem", "Origem", [...dados.canais, linhaTotal], dados.medindo) +
      `<p style="font-size:12px;opacity:.65;margin:-4px 0 16px">${aviso} Cadastros contam pelo mês em que a conta foi criada; VIP é assinatura paga da modelo que trouxe o cliente (cortesias e chargebacks não contam).</p>` +
      tabela("Funil de conversão por modelo", "Modelo", dados.modelos, dados.medindo);
  };
})();
