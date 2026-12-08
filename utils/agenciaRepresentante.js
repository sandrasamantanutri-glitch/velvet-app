// Agência que representa as modelos: recebe a parte delas e faz os pagamentos
// por fora da Velvet. As consultas leem as colunas via to_jsonb para continuar
// funcionando antes de a migração add_agencia_representa_modelos_e_parceria.sql
// ser aplicada (nesse caso, ninguém é representante).

async function agenciaRepresentaModelos(db, agenciaId) {
  const { rows } = await db.query(
    `SELECT COALESCE((to_jsonb(a)->>'representa_modelos')::boolean, false) AS representa
       FROM agencias a WHERE a.id = $1`,
    [agenciaId]
  );
  return rows[0]?.representa === true;
}

async function modeloPagaPelaAgencia(db, modeloId) {
  const { rows } = await db.query(
    `SELECT COALESCE((to_jsonb(a)->>'representa_modelos')::boolean, false) AS representa
       FROM modelos m JOIN agencias a ON a.id = m.agencia_id
      WHERE m.id = $1`,
    [modeloId]
  );
  return rows[0]?.representa === true;
}

// Condição SQL (sobre transacoes_agency, sem alias) que tira do saldo de saque
// as vendas que a agência paga — vale mesmo se a modelo sair da agência depois.
const SQL_FORA_DO_SAQUE =
  "COALESCE((to_jsonb(transacoes_agency)->>'pago_pela_agencia')::boolean, false) = false";

// Parte da agência parceira numa venda (0 quando não há parceria).
const sqlParceiraFee = (alias) => `COALESCE((to_jsonb(${alias})->>'parceira_fee')::numeric, 0)`;

// Tudo o que vai para agências numa venda: a fatia da agência + a parceria.
const sqlTotalAgencias = (alias) => `(${alias}.agency_fee + ${sqlParceiraFee(alias)})`;

module.exports = {
  agenciaRepresentaModelos, modeloPagaPelaAgencia, SQL_FORA_DO_SAQUE,
  sqlParceiraFee, sqlTotalAgencias
};
