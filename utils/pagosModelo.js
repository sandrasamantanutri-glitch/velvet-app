// Subconsulta escalar: total já pago à modelo via fechamento de mês (modelo_pagamentos).
// A partir de set/2026 o fechamento registra o ganho cheio do mês. Se o mês tem saque pago
// (modelo ou contabilidade), o dinheiro transferido é o dos saques e o fechamento não desconta nada:
// a diferença entre o fechamento e os saques continua no saldo até ser sacada.
// Mês sem nenhum saque pago: o próprio fechamento foi o pagamento e é descontado inteiro.
// (saldo = ganhos liberados − pagos − saques)
function pagosEfetivosSql(param) {
  return `(
    SELECT COALESCE(SUM(p.total_geral), 0)
    FROM modelo_pagamentos p
    WHERE p.modelo_id = ${param} AND p.status = 'pago'
      AND NOT (p.mes >= DATE '2026-09-01' AND EXISTS (
        SELECT 1 FROM saques sa
        WHERE sa.modelo_id = p.modelo_id AND sa.status = 'pago'
          AND COALESCE(TO_CHAR(sa.mes_referencia, 'YYYY-MM'), TO_CHAR(sa.processado_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')) = TO_CHAR(p.mes, 'YYYY-MM')
      ))
  )`;
}
module.exports = { pagosEfetivosSql };
