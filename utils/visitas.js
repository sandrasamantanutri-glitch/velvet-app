// Visitas anónimas aos perfis e funil visitante → cadastro → VIP.
// Tudo aqui continua a funcionar se a migração create_perfil_visitas.sql
// ainda não tiver sido aplicada (erro 42P01 = tabela inexistente).

const TABELA_INEXISTENTE = "42P01";
const CODIGO_VALIDO = /^[A-Za-z0-9-]{16,40}$/;

const CANAIS = [
  ["instagram", "Instagram"],
  ["tiktok", "TikTok"],
  ["direto", "Direto"],
  ["outros", "Outros"]
];

// Mesma classificação usada em /acessos-origem
const sqlCanal = (coluna) => `
  CASE
    WHEN LOWER(${coluna}) LIKE '%insta%'  THEN 'instagram'
    WHEN LOWER(${coluna}) LIKE '%tiktok%' THEN 'tiktok'
    WHEN LOWER(${coluna}) IN ('direto','direct','none','unknown','(direct)','(none)') THEN 'direto'
    ELSE 'outros'
  END`;

// Nunca lança erro: uma falha aqui não pode afetar o perfil.
async function registrarVisita(db, { visitante, modeloId, origem }) {
  const id = Number(modeloId);
  if (typeof visitante !== "string" || !CODIGO_VALIDO.test(visitante)) return;
  if (!Number.isInteger(id) || id <= 0) return;

  const origemLimpa = String(origem || "direto").trim().slice(0, 100) || "direto";

  try {
    await db.query(
      `INSERT INTO perfil_visitas (visitante_id, modelo_id, origem)
       SELECT $1::varchar, m.id, $3::varchar FROM modelos m WHERE m.id = $2
       ON CONFLICT (visitante_id, modelo_id, dia) DO NOTHING`,
      [visitante, id, origemLimpa]
    );
  } catch (err) {
    if (err.code !== TABELA_INEXISTENTE) console.error("Erro ao registrar visita:", err.message);
  }
}

// Liga as visitas dos últimos 30 dias à conta recém-criada.
// Nunca lança erro: uma falha aqui não pode impedir o cadastro.
async function vincularVisitas(db, visitante, clienteId) {
  if (typeof visitante !== "string" || !CODIGO_VALIDO.test(visitante) || !clienteId) return;

  try {
    await db.query(
      `UPDATE perfil_visitas SET cliente_id = $1
        WHERE visitante_id = $2 AND cliente_id IS NULL AND dia >= CURRENT_DATE - 30`,
      [clienteId, visitante]
    );
  } catch (err) {
    if (err.code !== TABELA_INEXISTENTE) console.error("Erro ao vincular visitas:", err.message);
  }
}

function intervaloDoMes(mes) {
  const [ano, m] = mes.split("-").map(Number);
  const proximo = m === 12 ? `${ano + 1}-01` : `${ano}-${String(m + 1).padStart(2, "0")}`;
  return [`${mes}-01`, `${proximo}-01`];
}

const zerado = () => ({
  visitantes: 0, visitantes_cadastrados: 0, visitantes_vip: 0, // funil dos visitantes
  cadastros: 0, vips: 0                                        // todos os cadastros do mês
});

function somar(destino, linha) {
  for (const campo of Object.keys(zerado())) destino[campo] += Number(linha[campo] || 0);
}

// agenciaId = null → todas as modelos (admin)
async function funilAcessos(db, mes, agenciaId = null) {
  const params = intervaloDoMes(mes);
  let filtroAgencia = "";
  if (agenciaId !== null) {
    params.push(agenciaId);
    filtroAgencia = "AND m.agencia_id = $3";
  }

  // Visitantes: cada pessoa conta uma vez por perfil no mês, na primeira origem.
  // Dos mesmos visitantes: quantos se cadastraram e quantos pagaram o VIP daquele perfil.
  let visitas = [];
  let desde = null;
  let medindo = true;
  try {
    const res = await db.query(
      `
      SELECT v.modelo_id, v.nome, ${sqlCanal("v.origem")} AS canal,
             COUNT(*)::int            AS visitantes,
             COUNT(v.cliente_id)::int AS visitantes_cadastrados,
             COUNT(*) FILTER (WHERE v.vip)::int AS visitantes_vip
      FROM (
       SELECT u.*, EXISTS (
         SELECT 1 FROM transacoes_agency t
          WHERE t.cliente_id = u.cliente_id
            AND t.modelo_id = u.modelo_id
            AND t.tipo = 'assinatura'
            AND t.status = 'pago'
       ) AS vip
       FROM (
        SELECT pv.visitante_id, pv.modelo_id,
               COALESCE(m.nome_exibicao, m.nome)               AS nome,
               (ARRAY_AGG(pv.origem ORDER BY pv.created_at))[1] AS origem,
               MAX(pv.cliente_id)                              AS cliente_id
        FROM perfil_visitas pv
        JOIN modelos m ON m.id = pv.modelo_id
        WHERE pv.dia >= $1 AND pv.dia < $2 ${filtroAgencia}
        GROUP BY pv.visitante_id, pv.modelo_id, COALESCE(m.nome_exibicao, m.nome)
       ) u
      ) v
      GROUP BY v.modelo_id, v.nome, canal
      `,
      params
    );
    visitas = res.rows;

    const inicioContagem = await db.query("SELECT TO_CHAR(MIN(dia), 'DD/MM/YYYY') AS desde FROM perfil_visitas");
    desde = inicioContagem.rows[0]?.desde || null;
  } catch (err) {
    if (err.code !== TABELA_INEXISTENTE) throw err;
    medindo = false;
  }

  // Cadastros do mês e quantos deles pagaram o VIP da modelo que os trouxe
  // (cortesias e chargebacks não contam)
  const cadastros = await db.query(
    `
    SELECT x.modelo_id, x.nome, x.canal,
           COUNT(*)::int                         AS cadastros,
           COUNT(*) FILTER (WHERE x.vip)::int    AS vips
    FROM (
      SELECT c.ref_modelo AS modelo_id,
             COALESCE(m.nome_exibicao, m.nome) AS nome,
             ${sqlCanal("c.origem_trafego")} AS canal,
             EXISTS (
               SELECT 1 FROM transacoes_agency t
                WHERE t.cliente_id = c.id
                  AND (c.ref_modelo IS NULL OR t.modelo_id = c.ref_modelo)
                  AND t.tipo = 'assinatura'
                  AND t.status = 'pago'
             ) AS vip
      FROM clientes c
      LEFT JOIN modelos m ON m.id = c.ref_modelo
      WHERE c.created_at >= $1 AND c.created_at < $2
        AND c.origem_trafego IS NOT NULL
        AND c.origem_trafego != ''
        ${filtroAgencia}
    ) x
    GROUP BY x.modelo_id, x.nome, x.canal
    `,
    params
  );

  const total = zerado();
  const porCanal = new Map(CANAIS.map(([canal, nome]) => [canal, { canal, nome, ...zerado() }]));
  const porModelo = new Map();

  for (const linha of [...visitas, ...cadastros.rows]) {
    const chave = linha.modelo_id ?? 0;
    if (!porModelo.has(chave)) {
      porModelo.set(chave, { modelo_id: linha.modelo_id, nome: linha.nome || "Sem modelo", ...zerado() });
    }
    somar(porModelo.get(chave), linha);
    somar(porCanal.get(linha.canal), linha);
    somar(total, linha);
  }

  return {
    medindo,
    desde,
    total,
    canais: [...porCanal.values()],
    modelos: [...porModelo.values()]
  };
}

module.exports = { registrarVisita, vincularVisitas, funilAcessos };
