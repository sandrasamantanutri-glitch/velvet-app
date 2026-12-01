// "visto = true" numa mensagem paga funciona como liberação do conteúdo
// (buscarConteudosJaPossuidosPorCliente, /api/chat/conteudo/:id, conteudo-status).
// Por isso o cliente só pode marcar como vista uma mensagem grátis ou já paga:
// todo pagamento de mídia (iPag, Stripe, cartão) grava conteudo_pacotes com status 'pago'.
// Sem esta trava, chamar o evento/rota de "visto" abria mídia paga sem pagar.
const { registrarLog } = require("./securityLog");

async function marcarVistoSeLiberado(db, { message_id, cliente_id, modelo_id = null, ip = null, user_agent = null }) {
  const { rowCount } = await db.query(
    `UPDATE messages m
        SET visto = true,
            updated_at = NOW()
      WHERE m.id = $1
        AND m.cliente_id = $2
        AND ($3::int IS NULL OR m.modelo_id = $3)
        AND (
          COALESCE(m.preco, 0) <= 0
          OR EXISTS (
            SELECT 1 FROM conteudo_pacotes cp
             WHERE cp.message_id = m.id
               AND cp.cliente_id = m.cliente_id
               AND cp.status = 'pago'
          )
        )`,
    [message_id, cliente_id, modelo_id]
  );

  if (!rowCount) {
    registrarLog(db, {
      tipo: "tentativa_liberacao_sem_pagamento",
      cliente_id,
      modelo_id,
      descricao: `Tentativa de marcar como vista mensagem paga sem pagamento — message_id ${message_id}`,
      ip,
      user_agent
    });
  }

  return rowCount > 0;
}

module.exports = { marcarVistoSeLiberado };
