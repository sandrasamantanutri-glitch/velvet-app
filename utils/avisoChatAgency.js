// Avisa o chat-agency (sala da inbox da modelo, onde quem atende está sempre
// conectado) que um pagamento foi confirmado, para a tela mudar sem recarregar.
// Chamar só depois do COMMIT. Nunca derruba o fluxo de pagamento.
function avisarChatAgency(io, { tipo, cliente_id, modelo_id, message_id } = {}) {
  try {
    if (!io || !Number(cliente_id) || !Number(modelo_id)) return;

    const sala = `inbox_modelo_${Number(modelo_id)}`;
    const dados = { cliente_id: Number(cliente_id), modelo_id: Number(modelo_id) };

    if (tipo === "conteudo" && Number(message_id)) {
      io.to(sala).emit("vendaConfirmada", { ...dados, message_id: Number(message_id) });
    } else if (tipo === "vip") {
      io.to(sala).emit("novaAssinatura", dados);
    }
  } catch (err) {
    console.error("Erro ao avisar chat-agency:", err.message);
  }
}

module.exports = { avisarChatAgency };
