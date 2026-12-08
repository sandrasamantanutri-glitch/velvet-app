// Funil de conversão, partilhado pelos painéis admin e agências.
(function () {
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const pct = (parte, todo) =>
    todo > 0 ? ` <small style="opacity:.65">(${(parte / todo * 100).toFixed(1).replace(".", ",")}%)</small>` : "";

  const num = (v) => Number(v || 0);

  // Cada coluna parte da anterior; a percentagem é sempre sobre a coluna à esquerda
  const FUNIL = {
    colunas: ["Visitaram", "Se cadastraram", "Viraram VIP"],
    celulas: (l) => [
      l.visitantes,
      l.visitantes_cadastrados + pct(l.visitantes_cadastrados, l.visitantes),
      l.visitantes_vip + pct(l.visitantes_vip, l.visitantes_cadastrados)
    ],
    temDados: (l) => num(l.visitantes) > 0,
    ordem: (a, b) => b.visitantes_vip - a.visitantes_vip || b.visitantes_cadastrados - a.visitantes_cadastrados || b.visitantes - a.visitantes
  };

  const CADASTROS = {
    colunas: ["Cadastros", "Viraram VIP"],
    celulas: (l) => [l.cadastros, l.vips + pct(l.vips, l.cadastros)],
    temDados: (l) => num(l.cadastros) > 0,
    ordem: (a, b) => b.vips - a.vips || b.cadastros - a.cadastros
  };

  function tabela(titulo, primeira, linhas, tipo, total) {
    const todas = total ? [...linhas, total] : linhas;
    const corpo = todas.length
      ? todas.map((l) =>
          `<tr><td>${esc(l.nome)}</td>${tipo.celulas(l).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")
      : `<tr><td colspan="${tipo.colunas.length + 1}">Sem dados neste mês</td></tr>`;

    return `
      <div class="card" style="overflow-x:auto">
        <h3>${titulo}</h3>
        <table class="table">
          <thead><tr><th>${primeira}</th>${tipo.colunas.map((c) => `<th>${c}</th>`).join("")}</tr></thead>
          <tbody>${corpo}</tbody>
        </table>
      </div>`;
  }

  const nota = (texto) => `<p style="font-size:12px;opacity:.65;margin:-4px 0 16px">${texto}</p>`;

  window.renderFunil = function (container, dados) {
    const total = { nome: "Total", ...dados.total };
    const modelos = (tipo) => dados.modelos.filter(tipo.temDados).sort(tipo.ordem);

    let funil;
    if (!dados.medindo) {
      funil = nota("A contagem de visitantes ainda não está ativada no banco de dados.");
    } else {
      funil =
        tabela("Funil de visitantes por origem", "Origem", dados.canais, FUNIL, total) +
        nota(`Acompanha as mesmas pessoas: das que visitaram um perfil sem conta, quantas se cadastraram e, dessas, quantas pagaram o VIP daquele perfil. ${dados.desde ? `Contagem iniciada em ${esc(dados.desde)}.` : "A contagem começa na primeira visita."} Números aproximados.`) +
        tabela("Funil de visitantes por modelo", "Modelo", modelos(FUNIL), FUNIL);
    }

    container.innerHTML =
      funil +
      tabela("Todos os cadastros do mês, por origem", "Origem", dados.canais, CADASTROS, total) +
      nota("Inclui quem se cadastrou antes de a contagem de visitantes começar, por isso não se compara com o funil acima. VIP é assinatura paga da modelo que trouxe o cliente (cortesias e chargebacks não contam).") +
      tabela("Todos os cadastros do mês, por modelo", "Modelo", modelos(CADASTROS), CADASTROS);
  };
})();
