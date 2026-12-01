// Identificadores do pagamento de uma invoice da Stripe (renovação de assinatura).
// Nas versões atuais da API a invoice não traz mais `payment_intent` nem `charge`:
// o vínculo fica em InvoicePayments. Endpoints em versão antiga ainda mandam os campos direto.
// Sem o payment_intent a venda nunca é liberada pelo sync diário e estorno/chargeback
// não encontram a transação.
// Erros da Stripe sobem de propósito: o webhook responde 500 e a Stripe reenvia o evento.
const idDe = v => (typeof v === "string" ? v : v?.id) || null;

async function obterPagamentoDaInvoice(stripe, invoice) {
  if (invoice.payment_intent) {
    return { paymentIntentId: idDe(invoice.payment_intent), chargeId: idDe(invoice.charge) };
  }

  const { data } = await stripe.invoicePayments.list({
    invoice: invoice.id,
    status: "paid",
    expand: ["data.payment.payment_intent"]
  });

  const pi = data.find(p => p.payment?.payment_intent)?.payment.payment_intent;

  return {
    paymentIntentId: idDe(pi),
    chargeId: idDe(pi?.latest_charge) || idDe(invoice.charge)
  };
}

module.exports = { obterPagamentoDaInvoice };
