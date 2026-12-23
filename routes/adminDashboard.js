// ========================================
// ADMIN DASHBOARD — API ROUTES
// ========================================

const express = require("express");
const router = express.Router();
const db = require("../db");
const { funilAcessos } = require("../utils/visitas");
const { pagosEfetivosSql } = require("../utils/pagosModelo");
const { modeloPagaPelaAgencia, SQL_FORA_DO_SAQUE, sqlParceiraFee, sqlTotalAgencias } = require("../utils/agenciaRepresentante");
const auth = require("../middleware/auth");
const authAdmin = require("../middleware/authAdmin");
const bcrypt = require("bcrypt");
const { enviarEmailAprovacao } = require("../email");
const { enviarEmailRejeicao } = require("../email");
const AWS = require('aws-sdk');
const multer = require('multer');
const multerS3 = require('multer-s3');
const upload = multer({ storage: multer.memoryStorage() });
const PDFDocument = require('pdfkit');
const { Resend: ResendPagamentos } = require('resend');
const _resendPagamentos = new ResendPagamentos(process.env.RESEND_API_KEY);
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

const s3Privado = new AWS.S3({
  endpoint: new AWS.Endpoint(process.env.R2_ENDPOINT),
  accessKeyId: process.env.R2_ACCESS_KEY_ID,
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  region: "auto",
  signatureVersion: "v4",
  s3ForcePathStyle: true
});

const s3Publico = new AWS.S3({
  endpoint: new AWS.Endpoint(process.env.R2_ENDPOINT),
  accessKeyId: process.env.R2_ACCESS_KEY_ID,
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  region: "auto",
  signatureVersion: "v4",
  s3ForcePathStyle: true
});

const uploadPublico = multer({
  storage: multerS3({
    s3: s3Publico,
    bucket: process.env.R2_BUCKET,
    contentType: multerS3.AUTO_CONTENT_TYPE,
    key: (req, file, cb) => {
      const ext = file.originalname.split(".").pop();
      const nome = `uploads/${req.user.id}/${Date.now()}-${file.fieldname}.${ext}`;
      cb(null, nome);
    }
  }),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB
  }
});

const uploadPrivado = multer({
  storage: multerS3({
    s3: s3Privado,
    bucket: process.env.R2_BUCKET_PRIVATE,
    contentType: multerS3.AUTO_CONTENT_TYPE,
    key: (req, file, cb) => {
      const ext = file.originalname.split(".").pop();
      const nome = `privado/${req.user.id}/${Date.now()}-${file.fieldname}.${ext}`;
      cb(null, nome);
    }
  }),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB
  }
});


// All routes require admin auth (cookie httpOnly é enviado automaticamente pelo browser)
router.use(auth, authAdmin);

// ========== HELPERS ==========

function parseMes(mesStr) {
  if (!mesStr) return null;
  const [ano, mes] = mesStr.split("-");
  if (!ano || !mes) return null;
  return { ano: Number(ano), mes: Number(mes) };
}

function paginate(query, defaultPage = 1, defaultLimit = 20) {
  let page = parseInt(query.page, 10);
  let limit = parseInt(query.limit, 10);

  if (!Number.isFinite(page) || page < 1) page = defaultPage;
  if (!Number.isFinite(limit) || limit < 1) limit = defaultLimit;

  limit = Math.min(limit, 100);

  const offset = (page - 1) * limit;

  return { limit, offset, page };
}

function assinarArquivoPrivado(key) {
  if (!key) return null;

  return s3Privado.getSignedUrl("getObject", {
    Bucket: process.env.R2_BUCKET_PRIVATE,
    Key: key,
    Expires: 60 * 10
  });
}

// ========== 1. OVERVIEW ==========

// Cache simples em memória para o overview (5 minutos)
let _overviewCache = null;
let _overviewCacheAt = 0;
const OVERVIEW_CACHE_TTL = 5 * 60 * 1000;

router.get("/name-admin", auth, authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      "SELECT id, nome FROM admin WHERE id = $1",
      [req.user.id]
    );

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/overview", auth, authAdmin, async (req, res) => {
  try {
    // Serve do cache se ainda for válido
    if (_overviewCache && Date.now() - _overviewCacheAt < OVERVIEW_CACHE_TTL) {
      return res.json(_overviewCache);
    }

    const [modelos, clientes, vips, fatd, fatm, fat12m, acessos, top] = await Promise.all([
      db.query(`
        SELECT COUNT(*) AS total
        FROM modelos
        WHERE ativo = true
          AND verificada = true
      `),

      db.query(`
        SELECT COUNT(*) AS total
        FROM clientes
        WHERE ativo = true
          AND (bloqueado IS NULL OR bloqueado = false)
      `),

      db.query(`
        SELECT COUNT(*) AS total
        FROM vip_subscriptions
        WHERE ativo = true
      `),

      db.query(`
        SELECT COALESCE(SUM(t.velvet_fee), 0) AS total
        FROM transacoes_agency t
        WHERE (CASE WHEN t.disponivel_em IS NOT NULL THEN DATE(t.disponivel_em AT TIME ZONE 'UTC') ELSE DATE(t.created_at AT TIME ZONE 'America/Sao_Paulo') END) = DATE(NOW() AT TIME ZONE 'America/Sao_Paulo')
          AND t.status = 'pago'
          AND (t.gateway IS DISTINCT FROM 'stripe' OR (t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW()))
      `),

      db.query(`
        SELECT COALESCE(SUM(t.taxa_gateway), 0) AS total
        FROM transacoes_agency t
        WHERE (CASE WHEN t.disponivel_em IS NOT NULL THEN DATE(t.disponivel_em AT TIME ZONE 'UTC') ELSE DATE(t.created_at AT TIME ZONE 'America/Sao_Paulo') END) = DATE(NOW() AT TIME ZONE 'America/Sao_Paulo')
          AND t.status = 'pago'
          AND (t.gateway IS DISTINCT FROM 'stripe' OR (t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW()))
      `),

      db.query(`
        SELECT
          TO_CHAR(meses.mes, 'YYYY-MM') AS mes,
          COALESCE(SUM(t.velvet_fee), 0) AS total
        FROM generate_series(
          DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo') - INTERVAL '11 months',
          DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo'),
          INTERVAL '1 month'
        ) AS meses(mes)
        LEFT JOIN transacoes_agency t
          ON DATE_TRUNC('month', CASE WHEN t.disponivel_em IS NOT NULL THEN t.disponivel_em AT TIME ZONE 'UTC' ELSE t.created_at AT TIME ZONE 'America/Sao_Paulo' END) = meses.mes
          AND t.status = 'pago'
          AND (t.gateway IS DISTINCT FROM 'stripe' OR (t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW()))
        GROUP BY meses.mes
        ORDER BY meses.mes ASC
      `),

      db.query(`
SELECT
  CASE
    WHEN LOWER(origem_trafego) LIKE '%instagram%' 
      OR LOWER(origem_trafego) LIKE '%insta%'
      OR LOWER(origem_trafego) LIKE '%src=instagram%' THEN 'Instagram'
    WHEN LOWER(origem_trafego) LIKE '%tiktok%'
      OR LOWER(origem_trafego) LIKE '%src=tiktok%' THEN 'TikTok'
    WHEN LOWER(origem_trafego) IN ('direto','direct','none','unknown','(direct)','(none)') THEN 'Direto'
    ELSE 'Outros'
  END AS origem,
  COUNT(*) AS total
FROM clientes
WHERE DATE_TRUNC('month', created_at AT TIME ZONE 'America/Sao_Paulo') = DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')
  AND origem_trafego IS NOT NULL
  AND origem_trafego != ''
GROUP BY 
  CASE
    WHEN LOWER(origem_trafego) LIKE '%instagram%' 
      OR LOWER(origem_trafego) LIKE '%insta%'
      OR LOWER(origem_trafego) LIKE '%src=instagram%' THEN 'Instagram'
    WHEN LOWER(origem_trafego) LIKE '%tiktok%'
      OR LOWER(origem_trafego) LIKE '%src=tiktok%' THEN 'TikTok'
    WHEN LOWER(origem_trafego) IN ('direto','direct','none','unknown','(direct)','(none)') THEN 'Direto'
    ELSE 'Outros'
  END
ORDER BY total DESC;
      `),

      db.query(`
        SELECT
          t.modelo_id,
          COALESCE(m.nome_exibicao, m.nome) AS nome,
          ROUND(COALESCE(SUM(t.valor_modelo), 0)::numeric, 2) AS ganhos,
          MAX(t.created_at) AS atualizado_em,
          (
            SELECT COUNT(*)
            FROM vip_subscriptions v
            WHERE v.modelo_id = t.modelo_id
              AND v.ativo = true
          ) AS assinantes
        FROM transacoes_agency t
        INNER JOIN modelos m ON m.id = t.modelo_id AND m.verificada = true AND m.ativo = true
        WHERE t.modelo_id IS NOT NULL
          AND t.status = 'pago'
          AND (
            (
              t.gateway IS DISTINCT FROM 'stripe'
              AND DATE_TRUNC('month', t.created_at AT TIME ZONE 'America/Sao_Paulo') = DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')
            ) OR (
              t.gateway = 'stripe'
              AND t.disponivel_em IS NOT NULL
              AND t.disponivel_em <= NOW()
              AND DATE(t.disponivel_em AT TIME ZONE 'UTC') >= DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')::date
              AND DATE(t.disponivel_em AT TIME ZONE 'UTC') <= (DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo') + INTERVAL '1 month - 1 day')::date
            )
          )
        GROUP BY t.modelo_id, m.nome_exibicao, m.nome
        ORDER BY ganhos DESC, atualizado_em DESC
        LIMIT 5
      `)
    ]);

    const payload = {
      total_modelos: Number(modelos.rows[0]?.total || 0),
      total_clientes: Number(clientes.rows[0]?.total || 0),
      vips_ativos: Number(vips.rows[0]?.total || 0),
      faturamento_dia: Number(fatd.rows[0]?.total || 0),
      faturamento_mes: Number(fatm.rows[0]?.total || 0),
      faturamento_12m: (fat12m.rows || []).map(r => ({
        mes: r.mes,
        total: Number(r.total || 0)
      })),
      acessos_origem: (acessos.rows || []).map(r => ({
        origem: r.origem,
        total: Number(r.total || 0)
      })),
      top_modelos: (top.rows || []).map(r => ({
        modelo_id: r.modelo_id,
        nome: r.nome,
        ganhos: Number(r.ganhos || 0),
        assinantes: Number(r.assinantes || 0)
      }))
    };

    _overviewCache = payload;
    _overviewCacheAt = Date.now();
    res.json(payload);
  } catch (err) {
    console.error("Erro overview:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 2. TRAFEGO ==========

// router.post("/acessos-origem", async (req, res) => {
//   try {
//     const {
//       modelo_id,
//       ref_modelo,
//       origem_trafego,
//       utm_source,
//       utm_medium,
//       utm_campaign,
//       utm_content,
//       utm_term,
//       referer,
//       landing_page,
//       current_url,
//       pagina
//     } = req.body;

//     const ip =
//       req.headers["cf-connecting-ip"] ||
//       req.headers["x-forwarded-for"]?.split(",")[0] ||
//       req.ip;

//     const userAgent = req.headers["user-agent"];

//     await db.query(
//       `
//       INSERT INTO acessos_origem (
//         user_id,
//         cliente_id,
//         modelo_id,
//         ref_modelo,
//         origem,
//         utm_source,
//         utm_medium,
//         utm_campaign,
//         utm_content,
//         utm_term,
//         referer,
//         landing_page,
//         current_url,
//         pagina,
//         ip,
//         user_agent,
//         created_at
//       )
//       VALUES (
//         $1,$2,$3,$4,$5,
//         $6,$7,$8,$9,$10,
//         $11,$12,$13,$14,$15,$16,NOW()
//       )
//       `,
//       [
//         req.user?.id || null,
//         req.user?.cliente_id || null,
//         modelo_id || ref_modelo || null,
//         ref_modelo || null,
//         origem_trafego || null,
//         utm_source || null,
//         utm_medium || null,
//         utm_campaign || null,
//         utm_content || null,
//         utm_term || null,
//         referer || null,
//         landing_page || null,
//         current_url || null,
//         pagina || null,
//         ip || null,
//         userAgent || null
//       ]
//     );

//     res.json({ ok: true });
//   } catch (err) {
//     console.error("Erro ao registrar origem:", err);
//     res.status(500).json({ error: "Erro ao registrar origem" });
//   }
// });

router.get("/acessos-funil", authAdmin, async (req, res) => {
  try {
    const mes = req.query.mes;
    if (!mes || !/^\d{4}-\d{2}$/.test(mes)) {
      return res.status(400).json({ error: "Parâmetro 'mes' inválido. Use YYYY-MM" });
    }
    res.json(await funilAcessos(db, mes));
  } catch (err) {
    console.error("Erro no funil de acessos:", err);
    res.status(500).json({ error: "Erro ao carregar o funil" });
  }
});

router.get("/acessos-origem", authAdmin, async (req, res) => {
  try {
    const mes = req.query.mes; // formato: YYYY-MM

    if (!mes || !/^\d{4}-\d{2}$/.test(mes)) {
      return res.status(400).json({ error: "Parâmetro 'mes' inválido. Use YYYY-MM" });
    }

    const inicio = `${mes}-01`;
    const fim = new Date(inicio);
    fim.setMonth(fim.getMonth() + 1);

    const params = [inicio, fim];

    // 🔹 TOTAL
    const totalRes = await db.query(
      `
      SELECT
        COUNT(*)::int AS total,

        COUNT(*) FILTER (
          WHERE LOWER(origem_trafego) LIKE '%instagram%'
             OR LOWER(origem_trafego) LIKE '%insta%'
             OR LOWER(origem_trafego) LIKE '%src=instagram%'
        )::int AS instagram,

        COUNT(*) FILTER (
          WHERE LOWER(origem_trafego) LIKE '%tiktok%'
             OR LOWER(origem_trafego) LIKE '%src=tiktok%'
        )::int AS tiktok,

        COUNT(*) FILTER (
          WHERE LOWER(origem_trafego) IN ('direto','direct','none','unknown')
        )::int AS direto

      FROM clientes
      WHERE created_at >= $1
        AND created_at < $2
        AND origem_trafego IS NOT NULL
        AND origem_trafego != ''
      `,
      params
    );

    // 🔹 DIÁRIO
    const diarioRes = await db.query(
      `
      SELECT
        TO_CHAR(created_at::date, 'DD/MM') AS dia,

        COUNT(*) FILTER (
          WHERE LOWER(origem_trafego) LIKE '%instagram%'
             OR LOWER(origem_trafego) LIKE '%insta%'
             OR LOWER(origem_trafego) LIKE '%src=instagram%'
        )::int AS instagram,

        COUNT(*) FILTER (
          WHERE LOWER(origem_trafego) LIKE '%tiktok%'
             OR LOWER(origem_trafego) LIKE '%src=tiktok%'
        )::int AS tiktok,

        COUNT(*) FILTER (
          WHERE LOWER(origem_trafego) IN ('direto','direct','none','unknown')
        )::int AS direto

      FROM clientes
      WHERE created_at >= $1
        AND created_at < $2
        AND origem_trafego IS NOT NULL
        AND origem_trafego != ''
      GROUP BY created_at::date
      ORDER BY created_at::date ASC
      `,
      params
    );

    // 🔹 TOP MODELOS
    const topModelosRes = await db.query(
      `
      SELECT
        c.ref_modelo AS modelo_id,
        COALESCE(m.nome_exibicao, m.nome, 'Modelo #' || c.ref_modelo) AS nome,

        COUNT(*) FILTER (
          WHERE LOWER(c.origem_trafego) LIKE '%instagram%'
             OR LOWER(c.origem_trafego) LIKE '%insta%'
             OR LOWER(c.origem_trafego) LIKE '%src=instagram%'
        )::int AS instagram,

        COUNT(*) FILTER (
          WHERE LOWER(c.origem_trafego) LIKE '%tiktok%'
             OR LOWER(c.origem_trafego) LIKE '%src=tiktok%'
        )::int AS tiktok,

        COUNT(*) FILTER (
          WHERE LOWER(c.origem_trafego) IN ('direto','direct','none','unknown')
        )::int AS direto,

        COUNT(*)::int AS total

      FROM clientes c
      LEFT JOIN modelos m ON m.id = c.ref_modelo
      WHERE c.created_at >= $1
        AND c.created_at < $2
        AND c.ref_modelo IS NOT NULL
        AND c.origem_trafego IS NOT NULL
        AND c.origem_trafego != ''
      GROUP BY c.ref_modelo, m.nome_exibicao, m.nome
      ORDER BY total DESC
      LIMIT 20
      `,
      params
    );

    const totais = totalRes.rows[0] || {};

    res.json({
      total: Number(totais.total || 0),
      instagram: Number(totais.instagram || 0),
      tiktok: Number(totais.tiktok || 0),
      direto: Number(totais.direto || 0),
      distribuicao: true,

      diario: (diarioRes.rows || []).map(r => ({
        dia: r.dia,
        instagram: Number(r.instagram || 0),
        tiktok: Number(r.tiktok || 0),
        direto: Number(r.direto || 0)
      })),

      top_modelos: (topModelosRes.rows || []).map(r => ({
        modelo_id: r.modelo_id,
        nome: r.nome,
        instagram: Number(r.instagram || 0),
        tiktok: Number(r.tiktok || 0),
        direto: Number(r.direto || 0),
        total: Number(r.total || 0)
      }))
    });

  } catch (err) {
    console.error("Erro /admin/dashboard/acessos:", err);
    res.status(500).json({ error: "Erro ao carregar acessos" });
  }
});

// ========== 3. ADMINS ==========

// Revoga todas as sessões do admin logado incrementando token_version
router.post("/revogar-sessoes", authAdmin, async (req, res) => {
  try {
    await db.query(
      "UPDATE admin SET token_version = COALESCE(token_version, 0) + 1 WHERE id = $1",
      [req.admin.id]
    );
    await db.query(
      `INSERT INTO admin_seguranca_historico (admin_id, acao, motivo, data)
       VALUES ($1, 'revogar_sessoes', 'Admin revogou todas as sessões ativas', NOW())`,
      [req.admin.id]
    );
    res.json({ ok: true, message: "Todas as sessões foram revogadas." });
  } catch (err) {
    console.error("Erro revogar sessoes:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/admins", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT id, email, created_at FROM admin ORDER BY id");
    res.json(rows);
  } catch (err) {
    console.error("Erro admins:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/admins", authAdmin, async (req, res) => {
  try {
    const { email, senha } = req.body;

    if (!email || !senha) {
      return res.status(400).json({ erro: "Email e senha obrigatórios" });
    }

    const adminLogadoId = req.admin.id;

    const emailNormalizado = email.trim().toLowerCase();
    const hash = await bcrypt.hash(senha, 10);

    const { rows } = await db.query(
      `
      INSERT INTO admin (email, senha)
      VALUES ($1, $2)
      RETURNING id, email, created_at
      `,
      [emailNormalizado, hash]
    );

    const novoAdmin = rows[0];

    await db.query(
  `
  INSERT INTO admin_seguranca_historico (
    user_id,
    tipo_user,
    admin_id,
    acao,
    motivo,
    data
  )
  VALUES ($1, $2, $3, $4, $5, NOW())
  `,
  [
    novoAdmin.id,
    "admin",
    adminLogadoId,
    "criacao",
    `Criou novo administrador: ${novoAdmin.email} (#${novoAdmin.id})`
  ]
);

    res.json(novoAdmin);
  } catch (err) {
    console.error("Erro criar admin:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.delete("/admins/:id", authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const adminLogadoId = req.admin.id;

    if (Number(id) === Number(adminLogadoId)) {
      return res.status(400).json({ erro: "Você não pode excluir seu próprio admin logado" });
    }

    const adminExistente = await db.query(
      "SELECT id, email FROM admin WHERE id = $1",
      [id]
    );

    if (!adminExistente.rows.length) {
      return res.status(404).json({ erro: "Admin não encontrado" });
    }

    const adminRemovido = adminExistente.rows[0];

    await db.query(
      "DELETE FROM admin WHERE id = $1",
      [id]
    );

    await db.query(
  `
  INSERT INTO admin_seguranca_historico (
    user_id,
    tipo_user,
    admin_id,
    acao,
    motivo,
    data
  )
  VALUES ($1, $2, $3, $4, $5, NOW())
  `,
  [
    adminRemovido.id,
    "admin",
    adminLogadoId,
    "exclusao",
    `Excluiu administrador: ${adminRemovido.email} (#${adminRemovido.id})`
  ]
);

await db.query(
  "DELETE FROM admin WHERE id = $1",
  [id]
);
    res.json({ ok: true });
  } catch (err) {
    console.error("Erro excluir admin:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 4. SEGURANÇA ==========

router.get("/seguranca", authAdmin, async (req, res) => {
  try {
    const m = parseMes(req.query.mes);
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20
    );

    const params = [];
    let where = "1=1";

    if (m) {
      params.push(m.mes, m.ano);
      where += ` AND EXTRACT(MONTH FROM h.data) = $${params.length - 1}
                 AND EXTRACT(YEAR FROM h.data) = $${params.length}`;
    }

    const countQ = await db.query(
      `SELECT COUNT(*) FROM admin_seguranca_historico h WHERE ${where}`,
      params
    );

    const total = Number(countQ.rows[0].count);

    params.push(limit, offset);

    const { rows } = await db.query(`
      SELECT 
        h.id,
        h.user_id,
        h.tipo_user,
        h.acao,
        h.motivo,
        h.data,
        h.admin_id,
        a.email AS admin_email
      FROM admin_seguranca_historico h
      LEFT JOIN admin a ON a.id = h.admin_id
      WHERE ${where}
      ORDER BY h.data DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    res.json({
      rows,
      totalPages: Math.ceil(total / limit),
      page
    });

  } catch (err) {
    console.error("Erro segurança:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 4b. SECURITY LOGS DE CLIENTES ==========

router.get("/security-logs", authAdmin, async (req, res) => {
  try {
    const { cliente_id, tipo, mes, busca } = req.query;
    const { limit, offset, page } = paginate(req.query);

    const params = [];
    const conditions = [];

    if (cliente_id && !isNaN(Number(cliente_id))) {
      params.push(Number(cliente_id));
      conditions.push(`sl.cliente_id = $${params.length}`);
    }

    if (tipo && typeof tipo === 'string' && tipo.trim()) {
      params.push(tipo.trim());
      conditions.push(`sl.tipo = $${params.length}`);
    }

    // Busca por trecho do texto (ex.: o que foi escrito no comentário)
    if (typeof busca === 'string' && busca.trim()) {
      params.push(`%${busca.trim().replace(/[\\%_]/g, '\\$&')}%`);
      conditions.push(`sl.descricao ILIKE $${params.length}`);
    }

    const m = parseMes(mes);
    if (m) {
      params.push(m.ano, m.mes);
      conditions.push(
        `EXTRACT(YEAR  FROM sl.created_at AT TIME ZONE 'America/Sao_Paulo') = $${params.length - 1}` +
        ` AND EXTRACT(MONTH FROM sl.created_at AT TIME ZONE 'America/Sao_Paulo') = $${params.length}`
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await db.query(
      `SELECT COUNT(*) FROM security_logs sl ${where}`,
      params
    );
    const total = Number(countRes.rows[0].count);

    params.push(limit, offset);

    const { rows } = await db.query(`
      SELECT
        sl.id,
        sl.tipo,
        sl.cliente_id,
        sl.modelo_id,
        sl.descricao,
        sl.ip,
        sl.user_agent,
        sl.created_at,
        c.nome AS cliente_nome
      FROM security_logs sl
      LEFT JOIN clientes c ON c.id = sl.cliente_id
      ${where}
      ORDER BY sl.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    res.json({ rows, totalPages: Math.ceil(total / limit) || 1, page, total });
  } catch (err) {
    console.error("Erro security-logs:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 5. CLIENTE RISCO ==========

router.get("/cliente-risco", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, Number(req.query.page) || 1, Number(req.query.limit) || 20);

  const countQ = await db.query(`
  SELECT COUNT(*) 
  FROM cliente_risco
  WHERE ativo = true
`);
    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT *
      FROM cliente_risco
      WHERE ativo = true
      ORDER BY criado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({ rows, totalPages: Math.ceil(total / limit), page });
  } catch (err) {
    console.error("Erro cliente-risco:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/cliente-risco/lookup/:id", authAdmin, async (req, res) => {
  try {
    const clienteId = req.params.id;

    // Busca nas duas tabelas de pagamento, pega o mais recente
    const { rows } = await db.query(`
      SELECT cliente_id, cpf, aceite_ip AS ip, fingerprint
      FROM pagamentos_pix
      WHERE cliente_id = $1 AND aceite_ip IS NOT NULL
      ORDER BY criado_em DESC
      LIMIT 1
    `, [clienteId]);

    if (rows.length) return res.json(rows[0]);

    const { rows: rows2 } = await db.query(`
      SELECT cliente_id, cpf, aceite_ip AS ip, fingerprint
      FROM pagamentos_cartao
      WHERE cliente_id = $1 AND aceite_ip IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 1
    `, [clienteId]);

    if (rows2.length) return res.json(rows2[0]);

    // Fallback sem IP mas com CPF/fingerprint
    const { rows: rows3 } = await db.query(`
      SELECT cliente_id, cpf, aceite_ip AS ip, fingerprint
      FROM pagamentos_cartao
      WHERE cliente_id = $1
      ORDER BY created_at DESC
      LIMIT 1
    `, [clienteId]);

    if (rows3.length) return res.json(rows3[0]);

    return res.status(404).json({ erro: "Nenhum dado encontrado para este cliente" });

  } catch (err) {
    console.error("Erro lookup cliente risco:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/cliente-risco/:id", authAdmin, async (req, res) => {
  try {
    const clienteId = Number(req.params.id);

    const { rows } = await db.query(`
      SELECT
        cliente_id,
        bloqueio_ip,
        bloqueio_cpf,
        bloqueio_fingerprint,
        criado_em,
        cpf,
        ip,
        fingerprint,
        nivel,
        motivo,
        ativo,
        expira_em,
        admin
      FROM cliente_risco
      WHERE cliente_id = $1
      LIMIT 1
    `, [clienteId]);

    if (!rows.length) {
      return res.status(404).json({ erro: "Cliente de risco não encontrado" });
    }

    res.json(rows[0]);

  } catch (err) {
    console.error("Erro buscar cliente-risco:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.post("/cliente-risco", authAdmin, async (req, res) => {
  try {
    const {
      cliente_id,
      cpf,
      ip,
      fingerprint,
      nivel,
      motivo,
      expira_em,
      bloqueio_ip,
      bloqueio_cpf,
      bloqueio_fingerprint
    } = req.body;

    const admin = req.session?.user?.email || req.admin?.email || "Admin";
    const admin_id = req.session?.user?.id || req.admin?.id;

    const client = await db.connect();

    try {
      await client.query("BEGIN");

      // 🔹 INSERIR CLIENTE RISCO
      const { rows } = await client.query(`
        INSERT INTO cliente_risco (
          cliente_id,
          cpf,
          ip,
          fingerprint,
          nivel,
          motivo,
          expira_em,
          bloqueio_ip,
          bloqueio_cpf,
          bloqueio_fingerprint,
          admin,
          criado_em
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
        RETURNING *
      `, [
        cliente_id,
        cpf || null,
        ip || null,
        fingerprint || null,
        nivel || null,
        motivo || null,
        expira_em || null,
        !!bloqueio_ip,
        !!bloqueio_cpf,
        !!bloqueio_fingerprint,
        admin
      ]);

      const clienteRisco = rows[0];

      // 🔹 INSERIR IP BLOQUEADO
      if (bloqueio_ip && ip) {
        await client.query(`
          INSERT INTO ips_bloqueados (ip, cliente_id, motivo, criado_em, expires_at)
          VALUES ($1, $2, $3, NOW(), $4)
          ON CONFLICT DO NOTHING
        `, [ip, cliente_id, motivo || null, expira_em || null]);
      }

      // 🔹 INSERIR CPF BLOQUEADO
      if (bloqueio_cpf && cpf) {
        await client.query(`
          INSERT INTO cpfs_bloqueados (cpf, cliente_id, motivo, created_at, expires_at)
          VALUES ($1, $2, $3, NOW(), $4)
          ON CONFLICT DO NOTHING
        `, [cpf, cliente_id, motivo || null, expira_em || null]);
      }

      // 🔹 INSERIR FINGERPRINT BLOQUEADO
      if (bloqueio_fingerprint && fingerprint) {
        await client.query(`
          INSERT INTO fingerprint_bloqueados (fingerprint, cliente_id, motivo, created_at, expires_at)
          VALUES ($1, $2, $3, NOW(), $4)
          ON CONFLICT DO NOTHING
        `, [fingerprint, cliente_id, motivo || null, expira_em || null]);
      }

      // 🔹 REGISTRAR NO HISTÓRICO DE SEGURANÇA
      const bloqueiosList = [
        bloqueio_ip && 'IP',
        bloqueio_cpf && 'CPF',
        bloqueio_fingerprint && 'Fingerprint'
      ].filter(Boolean).join(', ') || 'Nenhum';

      const descricaoAcao = `Cliente #${cliente_id} marcado como RISCO (${nivel || 'sem nível'}). ${motivo ? `Motivo: ${motivo}` : ''} Bloqueios: ${bloqueiosList}`;

      await client.query(`
        INSERT INTO admin_seguranca_historico (
          admin_id,
          motivo,
          data,
          user_id,
          tipo_user,
          acao
        )
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [
        admin_id,
        descricaoAcao,
        cliente_id,
        'cliente',
        'criar_cliente_risco'
      ]);

      await client.query("COMMIT");

      res.json(clienteRisco);

    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error("Erro criar cliente risco:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/dados-clientes-bloqueados", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20
    );

    const countQ = await db.query(`
      SELECT COUNT(*)
      FROM cliente_risco
    `);

    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT
        cr.cliente_id,
        cr.cpf,
        cr.ip,
        cr.fingerprint,
        cr.motivo,
        cr.criado_em,
        cr.admin_id,
        cr.admin,
        a.email AS admin_email
      FROM cliente_risco cr
      LEFT JOIN admin a ON a.id = cr.admin_id
      ORDER BY cr.criado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({
      rows,
      totalPages: Math.ceil(total / limit),
      page
    });

  } catch (err) {
    console.error("Erro dados-clientes-bloqueados:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.put("/cliente-risco/:id", authAdmin, async (req, res) => {
  try {
    const clienteId = req.params.id;
    const admin_id = req.user?.id;

    const atualQ = await db.query(
      `SELECT * FROM cliente_risco WHERE cliente_id = $1 LIMIT 1`,
      [clienteId]
    );

    if (!atualQ.rows.length) {
      return res.status(404).json({ erro: "Não encontrado" });
    }

    const atual = atualQ.rows[0];

    const nivel = req.body.nivel ?? atual.nivel;
    const motivo = req.body.motivo ?? atual.motivo;
    const expira_em = Object.prototype.hasOwnProperty.call(req.body, "expira_em")
      ? req.body.expira_em || null
      : atual.expira_em;

    const bloqueio_ip =
      Object.prototype.hasOwnProperty.call(req.body, "bloqueio_ip")
        ? req.body.bloqueio_ip === true || req.body.bloqueio_ip === "on" || req.body.bloqueio_ip === "true"
        : atual.bloqueio_ip;

    const bloqueio_cpf =
      Object.prototype.hasOwnProperty.call(req.body, "bloqueio_cpf")
        ? req.body.bloqueio_cpf === true || req.body.bloqueio_cpf === "on" || req.body.bloqueio_cpf === "true"
        : atual.bloqueio_cpf;

    const bloqueio_fingerprint =
      Object.prototype.hasOwnProperty.call(req.body, "bloqueio_fingerprint")
        ? req.body.bloqueio_fingerprint === true || req.body.bloqueio_fingerprint === "on" || req.body.bloqueio_fingerprint === "true"
        : atual.bloqueio_fingerprint;

    const admin =
      req.admin?.email ||
      req.session?.user?.email ||
      req.session?.user?.name ||
      atual.admin ||
      "Admin";

    const client = await db.connect();

    try {
      await client.query("BEGIN");

      // 🔹 ATUALIZAR CLIENTE RISCO
      const { rows } = await client.query(`
        UPDATE cliente_risco SET
          nivel = $1,
          bloqueio_ip = $2,
          bloqueio_cpf = $3,
          bloqueio_fingerprint = $4,
          motivo = $5,
          expira_em = $6,
          admin = $7
        WHERE cliente_id = $8
        RETURNING *
      `, [
        nivel,
        bloqueio_ip,
        bloqueio_cpf,
        bloqueio_fingerprint,
        motivo,
        expira_em,
        admin,
        clienteId
      ]);

      // 🔹 ATUALIZAR IP BLOQUEADO
      if (bloqueio_ip && atual.ip) {
        // Se foi marcado agora, insere
        await client.query(`
          INSERT INTO ips_bloqueados (ip, cliente_id, motivo, criado_em, expires_at)
          VALUES ($1, $2, $3, NOW(), $4)
          ON CONFLICT DO NOTHING
        `, [atual.ip, clienteId, motivo || null, expira_em || null]);
      } else if (!bloqueio_ip && atual.ip) {
        // Se foi desmarcado, remove
        await client.query(`
          DELETE FROM ips_bloqueados
          WHERE ip = $1 AND cliente_id = $2
        `, [atual.ip, clienteId]);
      }

      // 🔹 ATUALIZAR CPF BLOQUEADO
      if (bloqueio_cpf && atual.cpf) {
        await client.query(`
          INSERT INTO cpfs_bloqueados (cpf, cliente_id, motivo, created_at, expires_at)
          VALUES ($1, $2, $3, NOW(), $4)
          ON CONFLICT DO NOTHING
        `, [atual.cpf, clienteId, motivo || null, expira_em || null]);
      } else if (!bloqueio_cpf && atual.cpf) {
        await client.query(`
          DELETE FROM cpfs_bloqueados
          WHERE cpf = $1 AND cliente_id = $2
        `, [atual.cpf, clienteId]);
      }

      // 🔹 ATUALIZAR FINGERPRINT BLOQUEADO
      if (bloqueio_fingerprint && atual.fingerprint) {
        await client.query(`
          INSERT INTO fingerprint_bloqueados (fingerprint, cliente_id, motivo, created_at, expires_at)
          VALUES ($1, $2, $3, NOW(), $4)
          ON CONFLICT DO NOTHING
        `, [atual.fingerprint, clienteId, motivo || null, expira_em || null]);
      } else if (!bloqueio_fingerprint && atual.fingerprint) {
        await client.query(`
          DELETE FROM fingerprint_bloqueados
          WHERE fingerprint = $1 AND cliente_id = $2
        `, [atual.fingerprint, clienteId]);
      }

      // 🔹 REGISTRAR NO LOG
      const bloqueiosList = [
        bloqueio_ip && 'IP',
        bloqueio_cpf && 'CPF',
        bloqueio_fingerprint && 'Fingerprint'
      ].filter(Boolean).join(', ') || 'Nenhum';

      const descricaoAcao = `Cliente #${clienteId} atualizado em RISCO. Nível: ${nivel}, Bloqueios: ${bloqueiosList}`;

      await client.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, descricaoAcao, clienteId, 'cliente', 'editar_cliente_risco']);

      await client.query("COMMIT");

      res.json(rows[0]);

    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error("Erro atualizar cliente-risco:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.delete("/cliente-risco/:id", authAdmin, async (req, res) => {
  try {
    const clienteId = req.params.id;
    const admin_id = req.user?.id;
    const admin = req.admin?.email || req.session?.user?.email || "Admin";

    const client = await db.connect();

    try {
      await client.query("BEGIN");

      // 🔹 BUSCAR DADOS ANTES DE DELETAR
      const dodoRes = await client.query(
        `SELECT ip, cpf, fingerprint FROM cliente_risco WHERE cliente_id = $1`,
        [clienteId]
      );

      if (dodoRes.rows.length === 0) {
        return res.status(404).json({ erro: "Não encontrado" });
      }

      const { ip, cpf, fingerprint } = dodoRes.rows[0];

      // 🔹 DESATIVAR CLIENTE RISCO
      const { rows } = await client.query(`
        UPDATE cliente_risco
        SET
          ativo = false,
          admin = $1
        WHERE cliente_id = $2
        RETURNING *
      `, [admin, clienteId]);

      // 🔹 REMOVER DOS BLOQUEIOS
      if (ip) {
        await client.query(`DELETE FROM ips_bloqueados WHERE ip = $1 AND cliente_id = $2`, [ip, clienteId]);
      }
      if (cpf) {
        await client.query(`DELETE FROM cpfs_bloqueados WHERE cpf = $1 AND cliente_id = $2`, [cpf, clienteId]);
      }
      if (fingerprint) {
        await client.query(`DELETE FROM fingerprint_bloqueados WHERE fingerprint = $1 AND cliente_id = $2`, [fingerprint, clienteId]);
      }

      // 🔹 REGISTRAR NO LOG
      const descricaoAcao = `Cliente #${clienteId} removido da lista de risco`;

      await client.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, descricaoAcao, clienteId, 'cliente', 'remover_cliente_risco']);

      await client.query("COMMIT");

      res.json({ ok: true, row: rows[0] });

    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error("Erro desativar cliente-risco:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/logs-clientes-risco", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, 1, 20);

    const countQ = await db.query(`
      SELECT COUNT(*)
      FROM cliente_risco
    `);

    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT
        cliente_id,
        cpf,
        ip,
        fingerprint,
        motivo,
        ativo,
        criado_em,
        admin
      FROM cliente_risco
      ORDER BY criado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({
      rows,
      page,
      total,
      totalPages: Math.ceil(total / limit)
    });

  } catch (err) {
    console.error("Erro logs-clientes-risco:", err);
    res.status(500).json({ error: "Erro ao buscar logs de clientes risco" });
  }
});

// ========== 6. CLIENTE BLOQUEADO ==========

router.get("/clientes-bloqueados/lookup/:id", authAdmin, async (req, res) => {
  try {
    const clienteId = req.params.id;

    const { rows } = await db.query(`
      SELECT
        c.id AS cliente_id,
        u.id AS user_id,
        u.email,
        u.ativo,
        u.desativado_em,
        u.bloqueado,
        cd.nome_completo,
        cd.data_nascimento,
        COALESCE(pp.aceite_ip, pc.aceite_ip) AS ip,
        COALESCE(pp.fingerprint, pc.fingerprint) AS fingerprint,
        COALESCE(pp.cpf, pc.cpf) AS cpf
      FROM clientes c
      LEFT JOIN users u ON u.id = c.user_id
      LEFT JOIN clientes_dados cd ON cd.cliente_id = c.id
      LEFT JOIN LATERAL (
        SELECT aceite_ip, fingerprint, cpf
        FROM pagamentos_pix
        WHERE cliente_id = c.id AND aceite_ip IS NOT NULL
        ORDER BY criado_em DESC
        LIMIT 1
      ) pp ON true
      LEFT JOIN LATERAL (
        SELECT aceite_ip, fingerprint, cpf
        FROM pagamentos_cartao
        WHERE cliente_id = c.id AND aceite_ip IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 1
      ) pc ON true
      WHERE c.id = $1
      LIMIT 1
    `, [clienteId]);

    if (!rows.length) {
      return res.status(404).json({ erro: "Cliente não encontrado" });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro lookup cliente bloqueado:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/clientes-bloqueados", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, 1, 20);

    const countQ = await db.query(`
      SELECT COUNT(*)
      FROM clientes_bloqueados_cadastro
      WHERE COALESCE(bloqueado, true) = true
    `);

    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT
        id,
        cliente_id,
        user_id,
        email,
        nome_completo,
        data_nascimento,
        ativo,
        desativado_em,
        bloqueado,
        ip,
        fingerprint,
        cpf,
        nivel,
        motivo,
        bloqueio_ip,
        bloqueio_cpf,
        bloqueio_fingerprint,
        admin,
        criado_em
      FROM clientes_bloqueados_cadastro
      WHERE COALESCE(bloqueado, true) = true
      ORDER BY criado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({
      rows,
      totalPages: Math.ceil(total / limit),
      page
    });
  } catch (err) {
    console.error("Erro clientes-bloqueados:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/clientes-bloqueados/:id", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT *
      FROM clientes_bloqueados_cadastro
      WHERE cliente_id = $1
        AND COALESCE(bloqueado, true) = true
      LIMIT 1
    `, [req.params.id]);

    if (!rows.length) {
      return res.status(404).json({ erro: "Não encontrado" });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro buscar cliente bloqueado:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

router.get("/logs-clientes-bloqueados", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, 1, 20);

    const countQ = await db.query(`
      SELECT COUNT(*) FROM clientes_bloqueados_cadastro
    `);
    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT
        cb.cliente_id,
        cb.user_id,
        cb.email,
        cb.nome_completo,
        cb.cpf,
        cb.ip,
        cb.fingerprint,
        cb.motivo,
        cb.nivel,
        cb.bloqueado,
        cb.bloqueio_ip,
        cb.bloqueio_cpf,
        cb.bloqueio_fingerprint,
        cb.criado_em,
        cb.admin AS admin_email,
        COALESCE(cb.ip, pp.aceite_ip, pc.aceite_ip) AS ip_resolvido,
        COALESCE(cb.fingerprint, pp.fingerprint, pc.fingerprint) AS fingerprint_resolvido,
        COALESCE(cb.cpf, pp.cpf, pc.cpf) AS cpf_resolvido
      FROM clientes_bloqueados_cadastro cb
      LEFT JOIN LATERAL (
        SELECT aceite_ip, fingerprint, cpf
        FROM pagamentos_pix
        WHERE cliente_id = cb.cliente_id AND aceite_ip IS NOT NULL
        ORDER BY criado_em DESC
        LIMIT 1
      ) pp ON true
      LEFT JOIN LATERAL (
        SELECT aceite_ip, fingerprint, cpf
        FROM pagamentos_cartao
        WHERE cliente_id = cb.cliente_id AND aceite_ip IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 1
      ) pc ON true
      ORDER BY cb.criado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({ rows, page, total, totalPages: Math.ceil(total / limit) });

  } catch (err) {
    console.error("Erro logs-clientes-bloqueados:", err);
    res.status(500).json({ error: "Erro ao buscar logs de clientes bloqueados" });
  }
});

router.post("/clientes-bloqueados", authAdmin, async (req, res) => {
  const client = await db.connect();

 console.log("BODY recebido:", JSON.stringify(req.body));
  try {
    const {
      cliente_id,
      user_id,
      email,
      nome_completo,
      data_nascimento,
      ativo,
      bloqueado,
      ip,
      fingerprint,
      cpf,
      nivel,
      motivo,
      bloqueio_ip,
      bloqueio_cpf,
      bloqueio_fingerprint
    } = req.body;

    const admin =
      req.admin?.email ||
      req.session?.user?.email ||
      req.session?.user?.name ||
      "Admin";

    const admin_id = req.session?.user?.id || req.admin?.id;

    await client.query("BEGIN");

    const ativoFinal = ativo === true || ativo === "true";
    const bloqueadoFinal = bloqueado === true || bloqueado === "true";

    // 1️⃣ Inserir em clientes_bloqueados_cadastro
    const { rows } = await client.query(`
      INSERT INTO clientes_bloqueados_cadastro (
        cliente_id,
        cliente_id_original,
        user_id,
        email,
        nome_completo,
        data_nascimento,
        ativo,
        desativado_em,
        bloqueado,
        ip,
        fingerprint,
        cpf,
        nivel,
        motivo,
        bloqueio_ip,
        bloqueio_cpf,
        bloqueio_fingerprint,
        admin,
        criado_em
      )
      VALUES (
        $1,$1,$2,$3,$4,$5,$6,NOW(),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW()
      )
      RETURNING *
    `, [
      cliente_id,
      user_id || null,
      email || null,
      nome_completo || null,
      data_nascimento || null,
      ativoFinal,
      bloqueadoFinal,
      ip || null,
      fingerprint || null,
      cpf || null,
      nivel || null,
      motivo || null,
      !!bloqueio_ip,
      !!bloqueio_cpf,
      !!bloqueio_fingerprint,
      admin
    ]);

    // 2️⃣ Atualizar users (dispara o trigger automaticamente)
    if (user_id) {
      await client.query(`
        UPDATE users
        SET
          ativo = $1,
          bloqueado = $2,
          updated_at = NOW()
        WHERE id = $3
      `, [
        ativoFinal,
        bloqueadoFinal,
        user_id
      ]);
    }

    // 3️⃣ Atualizar clientes (caso o trigger não execute)
    await client.query(`
      UPDATE clientes
      SET
        bloqueado = $1,
        ativo = $2,
        desativado_em = NOW()
      WHERE id = $3
    `, [bloqueadoFinal, ativoFinal, cliente_id]);

    // 4️⃣ Atualizar clientes_dados
    await client.query(`
      UPDATE clientes_dados
      SET
        ativo = $1,
        atualizado_em = NOW()
      WHERE cliente_id = $2
    `, [ativoFinal, cliente_id]);

    // 5️⃣ Atualizar vip_subscriptions
    await client.query(`
      UPDATE vip_subscriptions
      SET
        ativo = $1,
        updated_at = NOW()
      WHERE cliente_id = $2
    `, [ativoFinal, cliente_id]);

    // 6️⃣ Registrar no histórico de segurança
    const descricaoAcao = `Cliente #${cliente_id} adicionado à lista de bloqueados. Nível: ${nivel || 'sem nível'}. ${motivo ? `Motivo: ${motivo}` : ''} Bloqueios: ${[
      bloqueio_ip && 'IP',
      bloqueio_cpf && 'CPF',
      bloqueio_fingerprint && 'Fingerprint'
    ].filter(Boolean).join(', ') || 'Nenhum'}`;

    await client.query(`
      INSERT INTO admin_seguranca_historico (
        admin_id,
        motivo,
        data,
        user_id,
        tipo_user,
        acao
      )
      VALUES ($1, $2, NOW(), $3, $4, $5)
    `, [
      admin_id,
      descricaoAcao,
      cliente_id,
      'cliente',
      'bloqueio_cadastro'
    ]);

    await client.query("COMMIT");

    res.json(rows[0]);

  } catch (err) {
  await client.query("ROLLBACK");

  console.error("ERRO COMPLETO:", {
    message: err.message,
    code: err.code,
    detail: err.detail,
    table: err.table,
    column: err.column,
    constraint: err.constraint
  });

  if (err.code === "23505") {
    return res.status(409).json({
      erro: "Cliente já está cadastrado na lista de bloqueados"
    });
  }

  res.status(500).json({ erro: "Erro interno", details: err.message });
}
});

router.put("/clientes-bloqueados/:id", authAdmin, async (req, res) => {
  const client = await db.connect();

  try {
    const {
      nivel,
      motivo,
      bloqueio_ip,
      bloqueio_cpf,
      bloqueio_fingerprint
    } = req.body;

    const admin =
      req.admin?.email ||
      req.session?.user?.email ||
      req.session?.user?.name ||
      "Admin";

    const admin_id = req.session?.user?.id || req.admin?.id;

    await client.query("BEGIN");

    // 1️⃣ Atualizar clientes_bloqueados_cadastro
    const { rows } = await client.query(`
      UPDATE clientes_bloqueados_cadastro
      SET
        nivel = $1,
        motivo = $2,
        bloqueio_ip = $3,
        bloqueio_cpf = $4,
        bloqueio_fingerprint = $5,
        admin = $6,
        ativo = false,
        bloqueado = true,
        desativado_em = COALESCE(desativado_em, NOW())
      WHERE cliente_id = $7
      RETURNING *
    `, [
      nivel || null,
      motivo || null,
      !!bloqueio_ip,
      !!bloqueio_cpf,
      !!bloqueio_fingerprint,
      admin,
      req.params.id
    ]);

    if (!rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ erro: "Não encontrado" });
    }

    const bloqueado = rows[0];

    // 2️⃣ Atualizar users (dispara o trigger automaticamente)
    if (bloqueado.user_id) {
      await client.query(`
        UPDATE users
        SET
          ativo = false,
          bloqueado = true,
          updated_at = NOW()
        WHERE id = $1
      `, [bloqueado.user_id]);
    }

    // 3️⃣ Atualizar clientes (caso o trigger não execute)
    await client.query(`
      UPDATE clientes
      SET
        bloqueado = true,
        ativo = false,
        desativado_em = NOW()
      WHERE id = $1
    `, [req.params.id]);

    // 4️⃣ Atualizar clientes_dados
    await client.query(`
      UPDATE clientes_dados
      SET
        ativo = false,
        atualizado_em = NOW()
      WHERE cliente_id = $1
    `, [req.params.id]);

    // 5️⃣ Atualizar vip_subscriptions
    await client.query(`
      UPDATE vip_subscriptions
      SET
        ativo = false,
        updated_at = NOW()
      WHERE cliente_id = $1
    `, [req.params.id]);

    // 6️⃣ Registrar no histórico de segurança
    const descricaoAcao = `Cliente #${req.params.id} atualizado na lista de bloqueados. Nível: ${nivel || 'sem nível'}. ${motivo ? `Motivo: ${motivo}` : ''} Bloqueios: ${[
      bloqueio_ip && 'IP',
      bloqueio_cpf && 'CPF',
      bloqueio_fingerprint && 'Fingerprint'
    ].filter(Boolean).join(', ') || 'Nenhum'}`;

    await client.query(`
      INSERT INTO admin_seguranca_historico (
        admin_id,
        motivo,
        data,
        user_id,
        tipo_user,
        acao
      )
      VALUES ($1, $2, NOW(), $3, $4, $5)
    `, [
      admin_id,
      descricaoAcao,
      req.params.id,
      'cliente',
      'atualizar_bloqueio'
    ]);

    await client.query("COMMIT");

    res.json(bloqueado);

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Erro atualizar cliente bloqueado:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  } finally {
    client.release();
  }
});

router.delete("/clientes-bloqueados/:id", authAdmin, async (req, res) => {
  const client = await db.connect();

  try {
    const admin =
      req.admin?.email ||
      req.session?.user?.email ||
      req.session?.user?.name ||
      "Admin";

    const admin_id = req.session?.user?.id || req.admin?.id;

    await client.query("BEGIN");

    // 1️⃣ Atualizar clientes_bloqueados_cadastro
    const { rows } = await client.query(`
      UPDATE clientes_bloqueados_cadastro
      SET
        ativo = true,
        bloqueado = false,
        admin = $1
      WHERE cliente_id = $2
      RETURNING *
    `, [admin, req.params.id]);

    if (!rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ erro: "Não encontrado" });
    }

    const bloqueado = rows[0];

    // 2️⃣ Atualizar users (dispara o trigger automaticamente)
    if (bloqueado.user_id) {
      await client.query(`
        UPDATE users
        SET
          ativo = true,
          bloqueado = false,
          updated_at = NOW()
        WHERE id = $1
      `, [bloqueado.user_id]);
    }

    // 3️⃣ Atualizar clientes (caso o trigger não execute)
    await client.query(`
      UPDATE clientes
      SET
        bloqueado = false,
        ativo = true,
        desativado_em = NOW()
      WHERE id = $1
    `, [req.params.id]);

    // 4️⃣ Atualizar clientes_dados
    await client.query(`
      UPDATE clientes_dados
      SET
        ativo = true,
        atualizado_em = NOW()
      WHERE cliente_id = $1
    `, [req.params.id]);

    // 5️⃣ Atualizar vip_subscriptions
    await client.query(`
      UPDATE vip_subscriptions
      SET
        ativo = true,
        updated_at = NOW()
      WHERE cliente_id = $1
    `, [req.params.id]);

    // 6️⃣ Registrar no histórico de segurança
    const descricaoAcao = `Cliente #${req.params.id} removido da lista de bloqueados. Nível anterior: ${bloqueado.nivel || 'sem nível'}. Motivo anterior: ${bloqueado.motivo || 'sem motivo'}`;

    await client.query(`
      INSERT INTO admin_seguranca_historico (
        admin_id,
        motivo,
        data,
        user_id,
        tipo_user,
        acao
      )
      VALUES ($1, $2, NOW(), $3, $4, $5)
    `, [
      admin_id,
      descricaoAcao,
      req.params.id,
      'cliente',
      'remover_bloqueio'
    ]);

    await client.query("COMMIT");

    res.json({ ok: true, row: bloqueado });

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Erro remover cliente bloqueado:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  } finally {
    client.release();
  }
});

// ========== 7. VERIFICAÇÕES ==========

router.get("/verificacoes/modelos", auth, authAdmin, async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.max(Number(req.query.limit) || 20, 1);
    const offset = (page - 1) * limit;

    const countQ = await db.query(`
      SELECT COUNT(*)::int AS total
      FROM modelos_verificacao mv
      JOIN modelos m ON m.id = mv.modelo_id
    `);

    const total = countQ.rows[0]?.total || 0;
    const totalPages = Math.max(Math.ceil(total / limit), 1);

    const { rows } = await db.query(`
      SELECT
        mv.modelo_id,
        mv.modelo_id AS id,
        m.nome_exibicao AS modelo_nome,
        mv.documento_tipo,
        mv.status,
        mv.criado_em,
        mv.verificado_em
      FROM modelos_verificacao mv
      JOIN modelos m ON m.id = mv.modelo_id
      ORDER BY (mv.status = 'rejeitado') ASC, mv.criado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    res.json({
      rows,
      total,
      totalPages,
      page
    });

  } catch (err) {
    console.error("Erro listar verificações de modelos:", err);
    res.status(500).json({ error: "Erro interno" });
  }
});

router.get("/verificacoes/modelo/:id", auth, authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.params.id);

    const { rows } = await db.query(`
      SELECT
        mv.modelo_id,
        mv.documento_tipo,
        mv.doc_frente_url,
        mv.doc_verso_url,
        mv.selfie_url,
        mv.contrato_pdf_url,
        mv.status,
        mv.motivo_rejeicao,
        mv.declaracao,
        mv.criado_em,
        mv.verificado_em,

        m.nome_exibicao,
        m.bio,
        m.local,
        m.avatar,
        m.capa,
        m.agencia_id,
        m.verificada,
        m.feed,
        m.agencia_desde,
        m.atualizado_em,

        md.nome_completo,
        md.data_nascimento,
        md.telefone,
        md.endereco,
        md.pais,
        md.estado,
        md.cidade,
        md.instagram,
        md.tiktok,
        md.vip_preco,

        a.nome AS agencia_nome

      FROM modelos_verificacao mv
      JOIN modelos m ON m.id = mv.modelo_id
      LEFT JOIN modelos_dados md ON md.modelo_id = m.id
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN agencias a ON a.id = m.agencia_id
      WHERE mv.modelo_id = $1
      LIMIT 1
    `, [modelo_id]);

    if (!rows.length) {
      return res.status(404).json({ error: "Verificação não encontrada" });
    }

    const v = rows[0];

    res.json({
      ...v,
      avatar_url: assinarArquivoPrivado(v.avatar),
      capa_url: assinarArquivoPrivado(v.capa),
      doc_frente_url: assinarArquivoPrivado(v.doc_frente_url),
      doc_verso_url: assinarArquivoPrivado(v.doc_verso_url),
      selfie_url: assinarArquivoPrivado(v.selfie_url),
      contrato_pdf_url: assinarArquivoPrivado(v.contrato_pdf_url)
    });

  } catch (err) {
    console.error("Erro detalhe verificação modelo:", err);
    res.status(500).json({ error: "Erro interno" });
  }
});

router.put("/verificacoes/modelo/:id", auth, authAdmin, async (req, res) => {
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const modelo_id = Number(req.params.id);
    const { status, motivo_rejeicao, dados = {} } = req.body;

    if (!["aprovado", "rejeitado"].includes(status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Status inválido" });
    }

    if (status === "rejeitado" && (!motivo_rejeicao || !motivo_rejeicao.trim())) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Motivo da rejeição é obrigatório" });
    }

    const modeloRes = await client.query(`
      SELECT
        m.id,
        m.user_id,
        m.agencia_id AS agencia_id_atual,
        u.email
      FROM modelos m
      JOIN users u ON u.id = m.user_id
      WHERE m.id = $1
      LIMIT 1
    `, [modelo_id]);

    if (!modeloRes.rowCount) {
      throw new Error("Modelo não encontrado");
    }

    const user_id = modeloRes.rows[0].user_id;
    const email = modeloRes.rows[0].email;
    const agencia_id_atual = modeloRes.rows[0].agencia_id_atual;

    const novaAgenciaId =
      dados.agencia_id !== undefined &&
      dados.agencia_id !== null &&
      String(dados.agencia_id).trim() !== ''
        ? Number(dados.agencia_id)
        : null;

    const agenciaMudou = String(agencia_id_atual || '') !== String(novaAgenciaId || '');
    const atualizarAgenciaDesde = agenciaMudou && novaAgenciaId !== null;

    await client.query(`
      UPDATE modelos
      SET
        nome_exibicao = $1,
        local = $2,
        bio = $3,
        agencia_id = $4,
        atualizado_em = NOW(),
        verificada = $5,
        feed = CASE WHEN $5 = true THEN true ELSE feed END,
        agencia_desde = CASE
          WHEN $6 = true THEN NOW()
          ELSE agencia_desde
        END
      WHERE id = $7
    `, [
      dados.nome_exibicao || null,
      dados.local || null,
      dados.bio || null,
      novaAgenciaId,
      status === "aprovado",
      atualizarAgenciaDesde,
      modelo_id
    ]);

    await client.query(`
      INSERT INTO modelos_dados (
        modelo_id,
        nome_completo,
        data_nascimento,
        telefone,
        endereco,
        pais,
        estado,
        cidade,
        instagram,
        tiktok,
        vip_preco
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (modelo_id)
      DO UPDATE SET
        nome_completo = EXCLUDED.nome_completo,
        data_nascimento = EXCLUDED.data_nascimento,
        telefone = EXCLUDED.telefone,
        endereco = EXCLUDED.endereco,
        pais = EXCLUDED.pais,
        estado = EXCLUDED.estado,
        cidade = EXCLUDED.cidade,
        instagram = EXCLUDED.instagram,
        tiktok = EXCLUDED.tiktok,
        vip_preco = EXCLUDED.vip_preco
    `, [
      modelo_id,
      dados.nome_completo || null,
      dados.data_nascimento || null,
      dados.telefone || null,
      dados.endereco || null,
      dados.pais || null,
      dados.estado || null,
      dados.cidade || null,
      dados.instagram || null,
      dados.tiktok || null,
      dados.vip_preco || null
    ]);

    await client.query(`
      UPDATE modelos_verificacao
      SET
        status = $1,
        motivo_rejeicao = $2,
        verificado_em = NOW()
      WHERE modelo_id = $3
    `, [
      status,
      status === "rejeitado" ? motivo_rejeicao.trim() : null,
      modelo_id
    ]);

    await client.query("COMMIT");

    if (status === "aprovado" && email) {
      try {
        await enviarEmailAprovacao(email);
      } catch (e) {
        console.error("Erro enviar email aprovação:", e);
      }
    }

    if (status === "rejeitado" && email) {
      try {
        await enviarEmailRejeicao(email, motivo_rejeicao.trim());
      } catch (e) {
        console.error("Erro enviar email rejeição:", e);
      }
    }

    res.json({ message: "Processo concluído" });

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Erro atualizar verificação modelo:", err);
    res.status(500).json({ error: "Erro ao validar modelo", detail: err.message });
  } finally {
    client.release();
  }
});

router.get("/verificacoes-aprovadas", auth, authAdmin, async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = 10;
    const offset = (page - 1) * limit;

    const totalRes = await db.query(`
      SELECT COUNT(*)::int AS total
      FROM modelos_verificacao
      WHERE status = 'aprovado'
    `);

    const total = totalRes.rows[0]?.total || 0;
    const totalPages = Math.max(Math.ceil(total / limit), 1);

    const result = await db.query(`
      SELECT
        mv.modelo_id AS id,
        'modelo' AS tipo,
        m.nome_exibicao,
        mv.documento_tipo,
        mv.doc_frente_url,
        mv.doc_verso_url,
        mv.selfie_url,
        mv.verificado_em
      FROM modelos_verificacao mv
      JOIN modelos m ON m.id = mv.modelo_id
      WHERE mv.status = 'aprovado'
      ORDER BY mv.verificado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    const dados = result.rows.map(p => ({
      ...p,
      doc_frente_url: assinarArquivoPrivado(p.doc_frente_url),
      doc_verso_url: assinarArquivoPrivado(p.doc_verso_url),
      selfie_url: assinarArquivoPrivado(p.selfie_url)
    }));

    res.json({
      dados,
      totalPages,
      page
    });

  } catch (err) {
    console.error("Erro buscar aprovados:", err);
    res.status(500).json({ error: "Erro interno" });
  }
});

router.get("/verificacoes-rejeitadas", auth, authAdmin, async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = 10;
    const offset = (page - 1) * limit;

    const totalRes = await db.query(`
      SELECT COUNT(*)::int AS total
      FROM modelos_verificacao
      WHERE status = 'rejeitado'
    `);

    const total = totalRes.rows[0]?.total || 0;
    const totalPages = Math.max(Math.ceil(total / limit), 1);

    const result = await db.query(`
      SELECT
        mv.modelo_id AS id,
        'modelo' AS tipo,
        m.nome_exibicao,
        mv.documento_tipo,
        mv.doc_frente_url,
        mv.doc_verso_url,
        mv.selfie_url,
        mv.motivo_rejeicao,
        mv.verificado_em AS rejeitado_em
      FROM modelos_verificacao mv
      JOIN modelos m ON m.id = mv.modelo_id
      WHERE mv.status = 'rejeitado'
      ORDER BY mv.verificado_em DESC
      LIMIT $1 OFFSET $2
    `, [limit, offset]);

    const dados = result.rows.map(p => ({
      ...p,
      doc_frente_url: assinarArquivoPrivado(p.doc_frente_url),
      doc_verso_url: assinarArquivoPrivado(p.doc_verso_url),
      selfie_url: assinarArquivoPrivado(p.selfie_url)
    }));

    res.json({
      dados,
      totalPages,
      page
    });

  } catch (err) {
    console.error("Erro rejeitados:", err);
    res.status(500).json({ error: "Erro interno" });
  }
});

router.put("/perfis/:id/editar", auth, authAdmin, async (req, res) => {
  const { id } = req.params;
  const { dados } = req.body;

  try {
    await db.query(`
      UPDATE modelos
      SET nome_exibicao = $1,
          local = $2,
          bio = $3,
          agencia_id = $4
      WHERE id = $5
    `, [
      dados.nome_exibicao || null,
      dados.local || null,
      dados.bio || null,
      dados.agencia_id || null,
      id
    ]);

    await db.query(`
      INSERT INTO modelos_dados (
        modelo_id,
        nome_completo,
        data_nascimento,
        telefone,
        endereco,
        pais,
        estado,
        cidade,
        instagram,
        tiktok,
        vip_preco
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (modelo_id)
      DO UPDATE SET
        nome_completo = EXCLUDED.nome_completo,
        data_nascimento = EXCLUDED.data_nascimento,
        telefone = EXCLUDED.telefone,
        endereco = EXCLUDED.endereco,
        pais = EXCLUDED.pais,
        estado = EXCLUDED.estado,
        cidade = EXCLUDED.cidade,
        instagram = EXCLUDED.instagram,
        tiktok = EXCLUDED.tiktok,
        vip_preco = EXCLUDED.vip_preco
    `, [
      id,
      dados.nome_completo || null,
      dados.data_nascimento || null,
      dados.telefone || null,
      dados.endereco || null,
      dados.pais || null,
      dados.estado || null,
      dados.cidade || null,
      dados.instagram || null,
      dados.tiktok || null,
      dados.vip_preco || null
    ]);

    res.json({ message: "Atualizado com sucesso" });

  } catch (err) {
    console.error("Erro ao atualizar perfil modelo:", err);
    res.status(500).json({ error: "Erro ao atualizar dados" });
  }
});

router.get("/agencias-lista", auth, authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT id, nome
      FROM agencias
      ORDER BY nome ASC
    `);

    res.json(rows);
  } catch (err) {
    console.error("Erro listar agências:", err);
    res.status(500).json({ error: "Erro ao buscar agências" });
  }
});

// ========== 8. FECHAMENTO ==========FALTA

router.get("/fechamento", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT * FROM fechamento_mensal ORDER BY ano DESC, mes DESC");
    res.json(rows);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.post("/fechamento", async (req, res) => {
  try {
    const now = new Date();
    const ano = Number(req.body.ano) || now.getFullYear();
    const mes = Number(req.body.mes) || (now.getMonth() + 1);

    if (mes < 1 || mes > 12 || ano < 2020) return res.status(400).json({ erro: "Mês ou ano inválido" });

    const existing = await db.query(
      "SELECT id FROM fechamento_mensal WHERE ano = $1 AND mes = $2", [ano, mes]
    );
    if (existing.rows.length) return res.status(400).json({ erro: "Fechamento já existe para este mês" });

    const firstDay = `${ano}-${String(mes).padStart(2,'0')}-01`;
    const lastDay  = `${ano}-${String(mes).padStart(2,'0')}-${new Date(ano, mes, 0).getDate()}`;

    // Lógica caixa: PIX por data de compra SP + Stripe por data de liberação SP no mês
    const result = await db.query(`
      SELECT
        COALESCE(SUM(valor_bruto), 0) AS total_bruto,
        COALESCE(SUM(taxa_gateway), 0) AS total_taxas,
        COALESCE(SUM(agency_fee), 0) AS total_agency,
        COALESCE(SUM(velvet_fee), 0) AS total_velvet,
        COALESCE(SUM(valor_modelo), 0) AS total_modelos,
        COALESCE(SUM(CASE WHEN tipo = 'assinatura' THEN valor_bruto ELSE 0 END), 0) AS total_assinaturas,
        COALESCE(SUM(CASE WHEN tipo != 'assinatura' THEN valor_bruto ELSE 0 END), 0) AS total_midias
      FROM (
        -- PIX: compras do mês (liberadas na hora)
        SELECT valor_bruto, taxa_gateway, ${sqlTotalAgencias('transacoes_agency')} AS agency_fee, velvet_fee, valor_modelo, tipo
        FROM transacoes_agency
        WHERE status = 'pago'
          AND gateway IS DISTINCT FROM 'stripe'
          AND EXTRACT(YEAR  FROM created_at AT TIME ZONE 'America/Sao_Paulo') = $1
          AND EXTRACT(MONTH FROM created_at AT TIME ZONE 'America/Sao_Paulo') = $2

        UNION ALL

        -- Stripe: liberações que caíram neste mês (qualquer mês de compra)
        SELECT valor_bruto, taxa_gateway, ${sqlTotalAgencias('transacoes_agency')} AS agency_fee, velvet_fee, valor_modelo, tipo
        FROM transacoes_agency
        WHERE status = 'pago'
          AND gateway = 'stripe'
          AND disponivel_em IS NOT NULL
          AND disponivel_em <= NOW()
          AND DATE(disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $3::date
          AND DATE(disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $4::date
      ) t
    `, [ano, mes, firstDay, lastDay]);

    const r = result.rows[0];
    const { rows } = await db.query(`
      INSERT INTO fechamento_mensal (ano, mes, total_bruto, total_taxas, total_agency, total_velvet, total_modelos, total_assinaturas, total_midias)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *
    `, [ano, mes, r.total_bruto, r.total_taxas, r.total_agency, r.total_velvet, r.total_modelos, r.total_assinaturas, r.total_midias]);

    // Dispara automaticamente o fechamento das agências para o mesmo período
    try {
      const agencyDashboardRouter = require("./agencyDashboard");
      const resultadoAgencias = await agencyDashboardRouter.gerarFechamentosTodasAgencias(ano, mes);
      console.log(`[Fechamento] Agências: ${resultadoAgencias.geradas} geradas, ${resultadoAgencias.ignoradas} ignoradas`);
    } catch (err) {
      console.error("Erro ao gerar fechamentos das agências:", err.message);
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro fechamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/fechamento/detalhe/:ano/:mes", async (req, res) => {
  try {
    const { ano, mes } = req.params;

    const [fechQ, cbQ, lancQ, ajustesQ] = await Promise.all([
      db.query("SELECT * FROM fechamento_mensal WHERE ano=$1 AND mes=$2", [ano, mes]),
      db.query(`
        SELECT COUNT(*) AS qtd, COALESCE(SUM(valor),0) AS total
        FROM chargebacks
        WHERE EXTRACT(YEAR  FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $1
          AND EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $2
      `, [ano, mes]),
      db.query(`
        SELECT tipo, categoria, COALESCE(SUM(valor),0) AS total
        FROM lancamentos_bancarios WHERE ano=$1 AND mes=$2 GROUP BY tipo, categoria
      `, [ano, mes]),
      db.query("SELECT * FROM fechamento_ajustes WHERE fechamento_id=(SELECT id FROM fechamento_mensal WHERE ano=$1 AND mes=$2) ORDER BY tipo, created_at", [ano, mes]),
    ]);

    if (!fechQ.rows.length) return res.status(404).json({ erro: "Fechamento não encontrado" });

    const f = fechQ.rows[0];

    // Banco
    const banco = { entradas: 0, modelos: 0, agencias: 0, despesas: 0, outros: 0 };
    lancQ.rows.forEach(r => {
      const v = Number(r.total);
      if (r.tipo === 'entrada') banco.entradas += v;
      else if (r.categoria === 'pagamento_modelo') banco.modelos += v;
      else if (r.categoria === 'pagamento_agencia') banco.agencias += v;
      else if (r.categoria === 'despesa') banco.despesas += v;
      else banco.outros += v;
    });
    // Ajustes
    const ajustes = ajustesQ.rows;
    const total_taxas_reais = ajustes.filter(a => a.tipo === 'taxa_gateway').reduce((s,a) => s + Number(a.valor), 0);
    const total_retencoes   = ajustes.filter(a => a.tipo === 'retencao').reduce((s,a) => s + Number(a.valor), 0);
    // Salário de chatters (ex.: Silva Talents) costuma ser lançado no banco como "pagamento agência":
    // aqui sai de "agências" e passa a ser despesa da plataforma.
    const total_salarios    = ajustes.filter(a => a.tipo === 'salario_chatters').reduce((s,a) => s + Number(a.valor), 0);

    banco.salarios = Math.min(total_salarios, banco.agencias);
    banco.agencias = banco.agencias - banco.salarios;
    banco.saldo = banco.entradas - banco.modelos - banco.agencias - banco.salarios - banco.despesas - banco.outros;

    // Velvet líquido: fee + taxa coletada − taxas reais dos gateways − chargebacks − despesas − salários chatters
    const velvet_liquido =
      Number(f.total_velvet) +
      Number(f.total_taxas) -
      total_taxas_reais -
      Number(cbQ.rows[0].total) -
      banco.despesas -
      total_salarios;

    // O gateway desconta a taxa real antes de depositar, então o banco já vem líquido dela:
    // a comparação com o banco usa o mesmo líquido.
    const velvet_liquido_banco = velvet_liquido;

    // Disponível real = saldo banco
    banco.disponivel = banco.saldo;

    const diferenca = banco.disponivel - velvet_liquido_banco;

    // Análise inteligente
    const bruto = Number(f.total_bruto);
    const analise = [];

    // Chargebacks — usa criado_em (já filtrado acima por mês de registro, não de compra)
    const cbTotal = Number(cbQ.rows[0].total);
    const cbRate  = bruto > 0 ? (cbTotal / bruto * 100) : 0;
    if (cbRate > 1) analise.push({ tipo: 'alerta', texto: `Chargebacks em ${cbRate.toFixed(1)}% do bruto — acima do limite saudável de 1%.` });
    else if (cbRate > 0.5) analise.push({ tipo: 'aviso', texto: `Chargebacks em ${cbRate.toFixed(1)}% do bruto — atenção: próximo do limite de 1%.` });
    else if (cbRate > 0) analise.push({ tipo: 'ok', texto: `Chargebacks em ${cbRate.toFixed(2)}% do bruto — dentro do limite saudável (< 1%).` });

    // Conciliação — diferença inexplicada (após retidos)
    const difInexplicada = diferenca + total_retencoes;
    const difPct = velvet_liquido > 0 ? Math.abs(difInexplicada / velvet_liquido * 100) : 0;
    if (Math.abs(difInexplicada) < 50) {
      analise.push({ tipo: 'ok', texto: `Conciliação perfeita — diferença inexplicada menor que R$ 50.` });
    } else if (difPct <= 3) {
      analise.push({ tipo: 'aviso', texto: `Diferença inexplicada de ${Math.abs(difInexplicada).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})} (${difPct.toFixed(1)}% do líquido) — aceitável, mas vale conferir retenções.` });
    } else if (difPct <= 8) {
      analise.push({ tipo: 'alerta', texto: `Diferença inexplicada de ${Math.abs(difInexplicada).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})} (${difPct.toFixed(1)}% do líquido) — acima do esperado. Verifique taxas e retenções não lançadas.` });
    } else {
      analise.push({ tipo: 'critico', texto: `Diferença inexplicada de ${Math.abs(difInexplicada).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})} (${difPct.toFixed(1)}% do líquido) — crítico. Reconciliação manual necessária.` });
    }

    // Despesas
    const despesaPct = Number(f.total_velvet) > 0 ? (banco.despesas / Number(f.total_velvet) * 100) : 0;
    if (despesaPct > 50) analise.push({ tipo: 'alerta', texto: `Despesas operacionais representam ${despesaPct.toFixed(0)}% do fee Velvet — muito elevado.` });
    else if (despesaPct > 30) analise.push({ tipo: 'aviso', texto: `Despesas operacionais representam ${despesaPct.toFixed(0)}% do fee Velvet — acima do ideal (< 30%).` });

    // Repasses
    const modeloRate = bruto > 0 ? (Number(f.total_modelos) / bruto * 100) : 0;
    if (modeloRate > 85) analise.push({ tipo: 'info', texto: `Repasse a modelos representa ${modeloRate.toFixed(1)}% do bruto — margem Velvet muito apertada.` });
    const agRate = bruto > 0 ? (Number(f.total_agency) / bruto * 100) : 0;
    if (agRate > 15) analise.push({ tipo: 'info', texto: `Fees de agências representam ${agRate.toFixed(1)}% do bruto.` });

    // Distribuição financeira recomendada sobre o Velvet líquido estimado
    const distrib = velvet_liquido > 0 ? {
      base:           velvet_liquido,
      caixa:          Math.round(velvet_liquido * 0.20 * 100) / 100,
      prolabore:      Math.round(velvet_liquido * 0.50 * 100) / 100,
      reinvestimento: Math.round(velvet_liquido * 0.15 * 100) / 100,
      investimento:   Math.round(velvet_liquido * 0.15 * 100) / 100,
    } : null;

    res.json({ fechamento: f, chargebacks: { qtd: cbQ.rows[0].qtd, total: cbQ.rows[0].total }, banco, ajustes, total_taxas_reais, total_retencoes, total_salarios, velvet_liquido, velvet_liquido_banco, diferenca, difInexplicada, analise, distrib });
  } catch (err) {
    console.error("Erro detalhe fechamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.put("/fechamento/:id", async (req, res) => {
  try {
    const { observacoes } = req.body;
    const { rows } = await db.query(
      "UPDATE fechamento_mensal SET observacoes=$1 WHERE id=$2 RETURNING *",
      [observacoes || null, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ erro: "Não encontrado" });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.post("/fechamento-ajustes", async (req, res) => {
  try {
    const { fechamento_id, tipo, descricao, valor } = req.body;
    if (!fechamento_id || !tipo || !descricao || !valor) return res.status(400).json({ erro: "Campos obrigatórios" });
    const { rows } = await db.query(
      "INSERT INTO fechamento_ajustes (fechamento_id, tipo, descricao, valor) VALUES ($1,$2,$3,$4) RETURNING *",
      [fechamento_id, tipo, descricao, valor]
    );
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.delete("/fechamento-ajustes/:id", async (req, res) => {
  try {
    await db.query("DELETE FROM fechamento_ajustes WHERE id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

// atualiza chargebacks e despesas ao recriar
router.post("/fechamento/:id/recalcular", async (req, res) => {
  try {
    const fq = await db.query("SELECT ano, mes FROM fechamento_mensal WHERE id=$1", [req.params.id]);
    if (!fq.rows.length) return res.status(404).json({ erro: "Não encontrado" });
    const { ano, mes } = fq.rows[0];

    const firstDay = `${ano}-${String(mes).padStart(2,'0')}-01`;
    const lastDay  = `${ano}-${String(mes).padStart(2,'0')}-${new Date(ano, mes, 0).getDate()}`;

    // Lógica caixa: PIX por data de compra SP + Stripe por data de liberação SP no mês
    const result = await db.query(`
      SELECT
        COALESCE(SUM(valor_bruto), 0) AS total_bruto,
        COALESCE(SUM(taxa_gateway), 0) AS total_taxas,
        COALESCE(SUM(agency_fee), 0) AS total_agency,
        COALESCE(SUM(velvet_fee), 0) AS total_velvet,
        COALESCE(SUM(valor_modelo), 0) AS total_modelos,
        COALESCE(SUM(CASE WHEN tipo = 'assinatura' THEN valor_bruto ELSE 0 END), 0) AS total_assinaturas,
        COALESCE(SUM(CASE WHEN tipo != 'assinatura' THEN valor_bruto ELSE 0 END), 0) AS total_midias
      FROM (
        SELECT valor_bruto, taxa_gateway, ${sqlTotalAgencias('transacoes_agency')} AS agency_fee, velvet_fee, valor_modelo, tipo
        FROM transacoes_agency
        WHERE status = 'pago'
          AND gateway IS DISTINCT FROM 'stripe'
          AND EXTRACT(YEAR  FROM created_at AT TIME ZONE 'America/Sao_Paulo') = $1
          AND EXTRACT(MONTH FROM created_at AT TIME ZONE 'America/Sao_Paulo') = $2

        UNION ALL

        SELECT valor_bruto, taxa_gateway, ${sqlTotalAgencias('transacoes_agency')} AS agency_fee, velvet_fee, valor_modelo, tipo
        FROM transacoes_agency
        WHERE status = 'pago'
          AND gateway = 'stripe'
          AND disponivel_em IS NOT NULL
          AND disponivel_em <= NOW()
          AND DATE(disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $3::date
          AND DATE(disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $4::date
      ) t
    `, [ano, mes, firstDay, lastDay]);

    const r = result.rows[0];
    const { rows } = await db.query(`
      UPDATE fechamento_mensal SET
        total_bruto       = $1,
        total_taxas       = $2,
        total_agency      = $3,
        total_velvet      = $4,
        total_modelos     = $5,
        total_assinaturas = $6,
        total_midias      = $7
      WHERE id = $8 RETURNING *
    `, [r.total_bruto, r.total_taxas, r.total_agency, r.total_velvet, r.total_modelos, r.total_assinaturas, r.total_midias, req.params.id]);

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro recalcular:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 9. LANÇAMENTOS BANCÁRIOS ==========

router.get("/lancamentos-bancarios", async (req, res) => {
  try {
    const mes = parseInt(req.query.mes) || new Date().getMonth() + 1;
    const ano = parseInt(req.query.ano) || new Date().getFullYear();

    const { rows } = await db.query(
      `SELECT * FROM lancamentos_bancarios WHERE mes = $1 AND ano = $2 ORDER BY data ASC, id ASC`,
      [mes, ano]
    );

    const totais = rows.reduce((acc, r) => {
      const v = Number(r.valor);
      if (r.tipo === 'entrada') acc.entradas += v;
      else if (r.categoria === 'pagamento_modelo') acc.modelos += v;
      else if (r.categoria === 'pagamento_agencia') acc.agencias += v;
      else if (r.categoria === 'despesa') acc.despesas += v;
      else acc.outros += v;
      return acc;
    }, { entradas: 0, modelos: 0, agencias: 0, despesas: 0, outros: 0 });

    totais.saldo = totais.entradas - totais.modelos - totais.agencias - totais.despesas - totais.outros;

    res.json({ rows, totais, mes, ano });
  } catch (err) {
    console.error("Erro lancamentos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/lancamentos-bancarios", async (req, res) => {
  try {
    const { data, descricao, tipo, categoria, banco, modelo_nome, valor, observacao } = req.body;
    if (!data || !descricao || !tipo || !categoria || !valor) {
      return res.status(400).json({ erro: "Campos obrigatórios: data, descricao, tipo, categoria, valor" });
    }
    const d = new Date(data + 'T12:00:00');
    const mes = d.getMonth() + 1;
    const ano = d.getFullYear();
    const { rows } = await db.query(
      `INSERT INTO lancamentos_bancarios (data, descricao, tipo, categoria, banco, modelo_nome, valor, mes, ano, observacao)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [data, descricao, tipo, categoria, banco || null, modelo_nome || null, valor, mes, ano, observacao || null]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error("Erro criar lancamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.put("/lancamentos-bancarios/:id", async (req, res) => {
  try {
    const { data, descricao, tipo, categoria, banco, modelo_nome, valor, observacao } = req.body;
    const { rows } = await db.query(
      `UPDATE lancamentos_bancarios SET data=$1, descricao=$2, tipo=$3, categoria=$4, banco=$5, modelo_nome=$6, valor=$7, observacao=$8
       WHERE id=$9 RETURNING *`,
      [data, descricao, tipo, categoria, banco || null, modelo_nome || null, valor, observacao || null, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ erro: "Não encontrado" });
    res.json(rows[0]);
  } catch (err) {
    console.error("Erro editar lancamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.delete("/lancamentos-bancarios/:id", async (req, res) => {
  try {
    await db.query("DELETE FROM lancamentos_bancarios WHERE id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error("Erro deletar lancamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 10. DADOS BANCÁRIOS ==========

router.get("/dados-bancarios", async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, Number(req.query.page) || 1, Number(req.query.limit) || 20);
    const status = req.query.status;

    let where = "1=1";
    const params = [limit, offset];
    if (status) {
      where = "b.status = $3";
      params.push(status);
    }

    const countQ = await db.query(`SELECT COUNT(*) FROM modelo_dados_bancarios b WHERE ${where}`, status ? [status] : []);
    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT b.*, m.nome AS modelo_nome
      FROM modelo_dados_bancarios b
      LEFT JOIN modelos m ON m.id = b.modelo_id
      WHERE ${where}
      ORDER BY CASE WHEN b.status IN ('pendente','alteracao_pendente') THEN 0 ELSE 1 END, b.atualizado_em DESC NULLS LAST, b.criado_em DESC
      LIMIT $1 OFFSET $2
    `, params);

    res.json({ rows, totalPages: Math.ceil(total / limit), page });
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.get("/dados-bancarios/:id", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT * FROM modelo_dados_bancarios WHERE id = $1", [req.params.id]);
    if (!rows.length) return res.status(404).json({ erro: "Não encontrado" });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.put("/dados-bancarios/:id", authAdmin, async (req, res) => {
  try {
    const beforeQ = await db.query(
      `SELECT * 
         FROM modelo_dados_bancarios 
        WHERE id = $1 
        LIMIT 1`,
      [req.params.id]
    );

    if (!beforeQ.rows.length) {
      return res.status(404).json({ erro: "Registro bancário não encontrado" });
    }

    const anterior = beforeQ.rows[0];
    const fields = { ...req.body };
    if (fields.tipo) fields.tipo = fields.tipo.toLowerCase();
    const sets = [];
    const vals = [];
    let i = 1;

    for (const [key, val] of Object.entries(fields)) {
      if (["id", "modelo_id", "criado_em", "aprovado_em", "atualizado_em"].includes(key)) continue;
      sets.push(`${key} = $${i}`);
      vals.push(val);
      i++;
    }

    if (!sets.length) {
      return res.status(400).json({ erro: "Nenhum campo válido para atualizar" });
    }

    if (fields.status === "aprovado" && anterior.status !== "aprovado") {
      sets.push(`aprovado_em = NOW()`);
    }

    sets.push(`atualizado_em = NOW()`);
    vals.push(req.params.id);

    const { rows } = await db.query(
      `UPDATE modelo_dados_bancarios
          SET ${sets.join(", ")}
        WHERE id = $${i}
      RETURNING *`,
      vals
    );

    const atualizado = rows[0];

    let acao = "atualizacao_dados_bancarios";
    let motivo = `Dados bancários atualizados pelo admin. Status anterior: ${anterior.status || "null"}; novo status: ${atualizado.status || "null"}.`;

    if (anterior.status !== atualizado.status && atualizado.status === "aprovado") {
      acao = "aprovacao_dados_bancarios";
      motivo = `Dados bancários aprovados pelo admin. Status anterior: ${anterior.status || "null"}; novo status: aprovado.`;
    } else if (anterior.status !== atualizado.status && atualizado.status === "rejeitado") {
      acao = "rejeicao_dados_bancarios";
      motivo = `Dados bancários rejeitados pelo admin. Status anterior: ${anterior.status || "null"}; novo status: rejeitado.`;
    }

    await db.query(
      `INSERT INTO admin_seguranca_historico
        (user_id, tipo_user, acao, motivo, data, admin_id)
       VALUES
        ($1, $2, $3, $4, NOW(), $5)`,
      [
        atualizado.modelo_id,
        "modelo",
        acao,
        motivo,
        req.admin?.id || req.user?.id || null
      ]
    );

    res.json(atualizado);
  } catch (err) {
    console.error("Erro atualizar bancário:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 10. MODELOS ==========

router.get("/modelos-lista", async (req, res) => {
  try {
    const { rows } = await db.query(
      "SELECT id, nome FROM modelos WHERE ativo = true AND verificada = true ORDER BY nome"
    );
    res.json(rows);
  } catch (err) { 
    res.status(500).json({ erro: "Erro interno" }); 
  }
});

router.get("/modelos", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20
    );

    const busca = req.query.busca || "";
    const params = [];
    let where = "m.ativo = true AND m.verificada = true";

    if (busca) {
      params.push(`%${busca}%`);
      params.push(`%${busca}%`);
      params.push(busca);
      where += ` AND (m.nome ILIKE $1 OR m.nome_exibicao ILIKE $1 OR u.email ILIKE $2 OR m.id::text = $3)`;
    }

    const agencia = String(req.query.agencia || "");
    if (agencia === "sem") {
      where += " AND m.agencia_id IS NULL";
    } else if (agencia) {
      params.push(agencia);
      where += ` AND m.agencia_id::text = $${params.length}`;
    }

    const countQ = await db.query(`
      SELECT COUNT(*) AS count
      FROM modelos m
      LEFT JOIN users u ON u.id = m.user_id
      WHERE ${where}
    `, params);

    const total = Number(countQ.rows[0]?.count || 0);

    params.push(limit, offset);

    const { rows } = await db.query(`
      SELECT
        m.id,
        m.user_id,
        m.nome,
        m.nome_exibicao,
        m.verificada,
        m.local,
        m.bio,
        m.feed,
        m.agencia_id,
        m.ativo,
        m.created_at,
        m.atualizado_em,
        m.desativado_em,
        u.email,
        ag.nome AS agencia_nome
      FROM modelos m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN agencias ag ON ag.id = m.agencia_id
      WHERE ${where}
      ORDER BY m.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    res.json({
      rows,
      totalPages: Math.ceil(total / limit),
      page
    });
  } catch (err) {
    console.error("Erro modelos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/agencias", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT id, nome
      FROM agencias
      ORDER BY nome ASC
    `);

    res.json(rows);
  } catch (err) {
    console.error("Erro listar agências:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelos/:id", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT * FROM modelos WHERE id = $1", [req.params.id]);
    if (!rows.length) return res.status(404).json({ erro: "Não encontrado" });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.put("/modelos/:id", authAdmin, async (req, res) => {
  try {
    const modeloId = req.params.id;
    const adminId = req.admin?.id || req.user?.id || null;
    const fields = req.body;
    const sets = [];
    const vals = [];
    let i = 1;

    const allowed = [
      "nome",
      "nome_exibicao",
      "verificada",
      "feed",
      "bio",
      "local",
      "agencia_id",
      "ativo"
    ];

    const antesQ = await db.query(`
      SELECT id, nome, ativo, feed, bio, verificada, agencia_id
      FROM modelos
      WHERE id = $1
    `, [modeloId]);

    if (!antesQ.rows.length) {
      return res.status(404).json({ erro: "Modelo não encontrado" });
    }

    const antes = antesQ.rows[0];

    for (const [key, val] of Object.entries(fields)) {
      if (!allowed.includes(key)) continue;
      sets.push(`${key} = $${i}`);
      vals.push(val === "" ? null : val);
      i++;
    }

    if (!sets.length) {
      return res.status(400).json({ erro: "Nenhum campo para atualizar" });
    }

    if (Object.prototype.hasOwnProperty.call(fields, "ativo")) {
      if (fields.ativo === false || fields.ativo === "false") {
        sets.push(`desativado_em = NOW()`);
      } else if (fields.ativo === true || fields.ativo === "true") {
        sets.push(`desativado_em = NULL`);
      }
    }

    sets.push(`atualizado_em = NOW()`);
    vals.push(modeloId);

    const { rows } = await db.query(`
      UPDATE modelos
      SET ${sets.join(", ")}
      WHERE id = $${i}
      RETURNING *
    `, vals);

    const depois = rows[0];

    // log de desativação / reativação
    if (String(antes.ativo) !== String(depois.ativo)) {
      await db.query(`
        INSERT INTO admin_seguranca_historico
          (user_id, tipo_user, acao, motivo, data, admin_id)
        VALUES
          ($1, 'modelo', $2, $3, NOW(), $4)
      `, [
        modeloId,
        (depois.ativo === false ? "desativacao_modelo" : "reativacao_modelo"),
        `Modelo ${depois.nome || "#" + modeloId} teve status alterado para ativo=${depois.ativo}`,
        adminId
      ]);
    }

    // salvar classificacao_conteudo em modelos_dados quando presente
    if (Object.prototype.hasOwnProperty.call(fields, "classificacao_conteudo")) {
      const classif = fields.classificacao_conteudo || null;
      await db.query(`
        UPDATE modelos_dados
        SET classificacao_conteudo = $1, atualizado_em = NOW()
        WHERE modelo_id = $2
      `, [classif, modeloId]);
    }

    res.json(depois);
  } catch (err) {
    console.error("Erro atualizar modelo:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelos-dados/:id", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT * FROM modelos_dados WHERE modelo_id = $1", [req.params.id]);
    if (!rows.length) return res.status(404).json({ erro: "Não encontrado" });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.put("/modelos-dados/:id", authAdmin, async (req, res) => {
  try {
    const modeloId = req.params.id;
    const adminId = req.admin?.id || req.user?.id || null;
    const fields = req.body;
    const sets = [];
    const vals = [];
    let i = 1;

    const allowed = [
      "nome_completo",
      "data_nascimento",
      "telefone",
      "genero",
      "endereco",
      "pais",
      "estado",
      "cidade",
      "instagram",
      "tiktok",
      "seguidores_instagram",
      "seguidores_tiktok",
      "vip_preco",
      "classificacao_conteudo"
    ];

    // Seguidores digitados à mão: número inteiro; vazio vale 0 (o card mostra só o ícone)
    for (const campo of ["seguidores_instagram", "seguidores_tiktok"]) {
      if (!Object.prototype.hasOwnProperty.call(fields, campo)) continue;
      const n = Number(fields[campo] || 0);
      if (!Number.isInteger(n) || n < 0 || n > 2000000000) {
        return res.status(400).json({ erro: "Seguidores deve ser um número inteiro, sem pontos nem letras" });
      }
      fields[campo] = n;
    }

    const antesQ = await db.query(`
      SELECT modelo_id, vip_preco
      FROM modelos_dados
      WHERE modelo_id = $1
    `, [modeloId]);

    if (!antesQ.rows.length) {
      return res.status(404).json({ erro: "Dados do modelo não encontrados" });
    }

    const antes = antesQ.rows[0];

    for (const [key, val] of Object.entries(fields)) {
      if (!allowed.includes(key)) continue;
      sets.push(`${key} = $${i}`);
      vals.push(val === "" ? null : val);
      i++;
    }

    if (!sets.length) {
      return res.status(400).json({ erro: "Nenhum campo para atualizar" });
    }

    sets.push(`atualizado_em = NOW()`);
    vals.push(modeloId);

    const { rows } = await db.query(`
      UPDATE modelos_dados
      SET ${sets.join(", ")}
      WHERE modelo_id = $${i}
      RETURNING *
    `, vals);

    const depois = rows[0];

    if (
      Object.prototype.hasOwnProperty.call(fields, "vip_preco") &&
      String(antes.vip_preco) !== String(depois.vip_preco)
    ) {
      await db.query(`
        INSERT INTO admin_seguranca_historico
          (user_id, tipo_user, acao, motivo, data, admin_id)
        VALUES
          ($1, 'modelo', 'alteracao_vip_preco', $2, NOW(), $3)
      `, [
        modeloId,
        `VIP alterado de ${antes.vip_preco ?? "null"} para ${depois.vip_preco ?? "null"}`,
        adminId
      ]);
    }

    res.json(depois);
  } catch (err) {
    console.error("Erro atualizar modelos_dados:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 11. RANKING ==========

router.get("/ranking", authAdmin, async (req, res) => {
  try {
    const mes = String(req.query.mes || '').trim(); // YYYY-MM
    const params = [];
    let pixMes, stripeMes;

    if (mes) {
      const match = mes.match(/^(\d{4})-(\d{2})$/);
      if (!match) {
        return res.status(400).json({ erro: "Parâmetro mes inválido. Use YYYY-MM" });
      }
      params.push(Number(match[1]), Number(match[2]));
      pixMes = `
        EXTRACT(YEAR  FROM t.created_at AT TIME ZONE 'America/Sao_Paulo') = $1
        AND EXTRACT(MONTH FROM t.created_at AT TIME ZONE 'America/Sao_Paulo') = $2
      `;
      stripeMes = `
        EXTRACT(YEAR  FROM DATE(t.disponivel_em AT TIME ZONE 'UTC')) = $1
        AND EXTRACT(MONTH FROM DATE(t.disponivel_em AT TIME ZONE 'UTC')) = $2
      `;
    } else {
      pixMes = `
        DATE_TRUNC('month', t.created_at AT TIME ZONE 'America/Sao_Paulo') = DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')
      `;
      stripeMes = `
        DATE_TRUNC('month', DATE(t.disponivel_em AT TIME ZONE 'UTC')::timestamp) = DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')
      `;
    }

    const { rows } = await db.query(`
      SELECT
        t.modelo_id,
        m.nome,
        ROUND(COALESCE(SUM(t.valor_modelo), 0)::numeric, 2) AS ganhos_total,
        MAX(t.created_at) AS atualizado_em
      FROM transacoes_agency t
      LEFT JOIN modelos m ON m.id = t.modelo_id
      WHERE t.modelo_id IS NOT NULL
        AND t.status = 'pago'
        AND (
          (t.gateway IS DISTINCT FROM 'stripe' AND ${pixMes})
          OR
          (t.gateway = 'stripe' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() AND ${stripeMes})
        )
      GROUP BY t.modelo_id, m.nome
      ORDER BY ganhos_total DESC, atualizado_em DESC
      LIMIT 50
    `, params);

    res.json(rows);
  } catch (err) {
    console.error("Erro ranking:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 12. FINANCEIRO (RASTREIO) ==========

function makeGenericList(table, orderBy = "id DESC", dateColumn = null) {
  return async (req, res) => {
    try {
      const { limit, offset, page } = paginate(
        req.query,
        Number(req.query.page) || 1,
        Number(req.query.limit) || 20
      );

      const m = parseMes(req.query.mes);
      const clienteId = req.query.cliente_id ? parseInt(req.query.cliente_id, 10) : null;

      const params = [];
      const conds = [];

      if (dateColumn && m && Number.isInteger(m.mes) && Number.isInteger(m.ano)) {
        conds.push(`EXTRACT(MONTH FROM ${dateColumn}) = ${m.mes} AND EXTRACT(YEAR FROM ${dateColumn}) = ${m.ano}`);
      }
      if (clienteId && !isNaN(clienteId)) {
        params.push(clienteId);
        conds.push(`cliente_id = $${params.length}`);
      }

      const where = conds.length ? conds.join(" AND ") : "1=1";

      const countQ = await db.query(`SELECT COUNT(*) FROM ${table} WHERE ${where}`, params);
      const total = Number(countQ.rows[0].count);

      const { rows } = await db.query(
        `SELECT * FROM ${table} WHERE ${where} ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );

      res.json({ rows, totalPages: Math.ceil(total / limit), page });
    } catch (err) {
      console.error(`Erro ${table}:`, err);
      res.status(500).json({ erro: "Erro interno" });
    }
  };
}

router.get("/pagamentos-cartao", makeGenericList("pagamentos_cartao", "created_at DESC", "created_at"));
router.get("/pagamentos-pix", makeGenericList("pagamentos_pix", "criado_em DESC", "criado_em"));
router.get("/stripe-events", makeGenericList("stripe_events", "created_at DESC", "created_at"));
router.get("/safe2pay-events", makeGenericList("safe2pay_events", "created_at DESC", "created_at"));

// ── Listas com indicação de disponibilidade de saque (cartão Stripe pendente vs liberado) ──
// PIX e Safe2Pay nunca ficam "pendente" — só pagamentos via cartão dependem do disponivel_em.
function makeGenericListComDisponibilidade(table, orderBy, dateColumn, joinColumn) {
  return async (req, res) => {
    try {
      const { limit, offset, page } = paginate(
        req.query,
        Number(req.query.page) || 1,
        Number(req.query.limit) || 20
      );

      const m = parseMes(req.query.mes);
      const clienteId = req.query.cliente_id ? parseInt(req.query.cliente_id, 10) : null;

      const params = [];
      const conds = [];

      if (dateColumn && m && Number.isInteger(m.mes) && Number.isInteger(m.ano)) {
        conds.push(`EXTRACT(MONTH FROM t.${dateColumn}) = ${m.mes} AND EXTRACT(YEAR FROM t.${dateColumn}) = ${m.ano}`);
      }
      if (clienteId && !isNaN(clienteId)) {
        params.push(clienteId);
        conds.push(`t.cliente_id = $${params.length}`);
      }

      const where = conds.length ? conds.join(" AND ") : "1=1";

      const countQ = await db.query(`SELECT COUNT(*) FROM ${table} t WHERE ${where}`, params);
      const total = Number(countQ.rows[0].count);

      const { rows } = await db.query(
        `SELECT t.*,
           CASE
             WHEN ta.id IS NULL THEN NULL
             WHEN ta.disponivel_em IS NULL OR ta.disponivel_em > NOW() THEN 'pendente'
             ELSE 'liberado'
           END AS disponibilidade
         FROM ${table} t
         LEFT JOIN transacoes_agency ta
           ON ta.stripe_payment_intent_id = t.${joinColumn}
           AND ta.gateway = 'stripe'
         WHERE ${where}
         ORDER BY ${orderBy}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );

      res.json({ rows, totalPages: Math.ceil(total / limit), page });
    } catch (err) {
      console.error(`Erro ${table}:`, err);
      res.status(500).json({ erro: "Erro interno" });
    }
  };
}

router.get("/conteudo-pacotes", makeGenericListComDisponibilidade("conteudo_pacotes", "t.criado_em DESC", "criado_em", "payment_id"));
router.get("/premium-unlocks", makeGenericListComDisponibilidade("premium_unlocks", "t.created_at DESC", "created_at", "stripe_payment_intent_id"));
router.get("/vip-subscriptions", makeGenericListComDisponibilidade("vip_subscriptions", "t.updated_at DESC", "updated_at", "gateway_subscription_id"));

// ========== MÍDIAS ADMIN ==========

router.get("/midias-admin", async (req, res) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 24;
    const offset = (page - 1) * limit;
    const modelo_id = req.query.modelo_id || null;
    const tipo = req.query.tipo || null;
    const tipo_conteudo = req.query.tipo_conteudo || null;

    const params = [];
    let paramIdx = 1;
    let where = "c.ativo = TRUE";

    if (modelo_id) {
      where += ` AND c.modelo_id = $${paramIdx++}`;
      params.push(modelo_id);
    }
    if (tipo) {
      where += ` AND c.tipo = $${paramIdx++}`;
      params.push(tipo);
    }
    if (tipo_conteudo) {
      where += ` AND c.tipo_conteudo = $${paramIdx++}`;
      params.push(tipo_conteudo);
    }

    const countQ = await db.query(
      `SELECT COUNT(*) FROM conteudos c WHERE ${where}`,
      params
    );
    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(
      `SELECT c.id, c.modelo_id, c.tipo, c.tipo_conteudo, c.url,
              COALESCE(c.thumbnail_url, c.thumb_url) AS thumbnail_url,
              c.preco, c.descricao, c.criado_em,
              COALESCE(m.nome_exibicao, m.nome) AS modelo_nome
       FROM conteudos c
       LEFT JOIN modelos m ON m.id = c.modelo_id
       WHERE ${where}
       ORDER BY c.criado_em DESC
       LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
      [...params, limit, offset]
    );

    res.json({ rows, total, totalPages: Math.ceil(total / limit), page });
  } catch (err) {
    console.error("Erro midias-admin:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/midias-admin/modelos", async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT m.id, COALESCE(m.nome_exibicao, m.nome) AS nome, COUNT(c.id)::int AS total_midias
       FROM modelos m
       INNER JOIN conteudos c ON c.modelo_id = m.id AND c.ativo = TRUE
       GROUP BY m.id, m.nome_exibicao, m.nome
       ORDER BY total_midias DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error("Erro midias-admin modelos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.delete("/midias-admin/:id", async (req, res) => {
  const conteudo_id = Number(req.params.id);
  if (!conteudo_id) return res.status(400).json({ erro: "ID inválido" });

  try {
    const { rows } = await db.query(
      `SELECT id, url, tipo FROM conteudos WHERE id = $1`,
      [conteudo_id]
    );

    if (!rows.length) return res.status(404).json({ erro: "Mídia não encontrada" });

    const { url, tipo } = rows[0];
    const axios = require("axios");

    // Extrai ID do Cloudflare e chama API de deleção
    if (tipo === "imagem" || tipo === "image") {
      const match = url && url.match(/imagedelivery\.net\/[^/]+\/([^/]+)/);
      if (match) {
        const imageId = match[1];
        await axios.delete(
          `https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/images/v1/${imageId}`,
          { headers: { Authorization: `Bearer ${process.env.CF_IMAGES_TOKEN}` } }
        ).catch(e => console.warn("CF Images delete warn:", e.response?.data || e.message));
      }
    } else if (tipo === "video") {
      const match = url && url.match(/videodelivery\.net\/([^/?]+)|iframe\.videodelivery\.net\/([^/?]+)/);
      if (match) {
        const videoId = match[1] || match[2];
        await axios.delete(
          `https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/stream/${videoId}`,
          { headers: { Authorization: `Bearer ${process.env.CF_STREAM_TOKEN}` } }
        ).catch(e => console.warn("CF Stream delete warn:", e.response?.data || e.message));
      }
    }

    await db.query(
      `UPDATE conteudos SET ativo = FALSE, deletado_em = NOW() WHERE id = $1`,
      [conteudo_id]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("Erro deletar midia-admin:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 13. TRANSAÇÕES AGENCY ==========

router.get("/transacoes-agency", async (req, res) => {
  try {
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20
    );

    const modelo_id = req.query.modelo_id;
    const m = parseMes(req.query.mes);

    const DIA = `DATE(t.created_at AT TIME ZONE 'America/Sao_Paulo')`;

    // Apenas transações pagas, sem Stripe
    let where = "m.verificada = true AND m.ativo = true AND t.gateway != 'stripe' AND t.status = 'pago'";
    const params = [];
    let pIdx = 1;
    if (modelo_id) { where += ` AND t.modelo_id = $${pIdx}`; params.push(modelo_id); pIdx++; }
    if (m) {
      where += ` AND EXTRACT(YEAR  FROM ${DIA}) = $${pIdx}
                 AND EXTRACT(MONTH FROM ${DIA}) = $${pIdx + 1}`;
      params.push(m.ano, m.mes);
      pIdx += 2;
    }

    // Totais financeiros do período
    const totaisQ = await db.query(`
      SELECT
        COALESCE(SUM(t.valor_bruto),  0) AS bruto,
        COALESCE(SUM(t.valor_modelo), 0) AS modelo,
        COALESCE(SUM(t.velvet_fee),   0) AS velvet,
        COALESCE(SUM(t.agency_fee),   0) AS agency,
        COALESCE(SUM(${sqlParceiraFee('t')}), 0) AS parceira,
        COALESCE(SUM(t.taxa_gateway), 0) AS gateway
      FROM transacoes_agency t
      INNER JOIN modelos m ON m.id = t.modelo_id
      WHERE ${where}
    `, params);

    // Chargebacks do período
    const cbWhere = ['1=1'];
    const cbParams = [];
    let cbIdx = 1;
    if (modelo_id) { cbWhere.push(`modelo_id = $${cbIdx}`); cbParams.push(modelo_id); cbIdx++; }
    if (m) {
      cbWhere.push(`EXTRACT(YEAR  FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $${cbIdx}`);
      cbWhere.push(`EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $${cbIdx + 1}`);
      cbParams.push(m.ano, m.mes);
      cbIdx += 2;
    }
    const cbTotalQ = await db.query(
      `SELECT COALESCE(SUM(COALESCE(valor_modelo, valor)), 0) AS chargebacks FROM chargebacks WHERE ${cbWhere.join(' AND ')}`,
      cbParams
    );
    const cbPerDiaQ = await db.query(
      `SELECT TO_CHAR(DATE(criado_em AT TIME ZONE 'America/Sao_Paulo'), 'YYYY-MM-DD') AS dia,
              COALESCE(SUM(COALESCE(valor_modelo, valor)), 0) AS total
       FROM chargebacks WHERE ${cbWhere.join(' AND ')} GROUP BY 1`,
      cbParams
    );
    const cbMap = {};
    for (const r of cbPerDiaQ.rows) cbMap[r.dia] = Number(r.total);

    // Contagem de dias distintos
    const countQ = await db.query(`
      SELECT COUNT(DISTINCT ${DIA}) AS count
      FROM transacoes_agency t
      INNER JOIN modelos m ON m.id = t.modelo_id
      WHERE ${where}
    `, params);
    const totalLinhas = Number(countQ.rows[0]?.count || 0);

    const paramIdx = params.length + 1;
    const { rows } = await db.query(`
      SELECT
        TO_CHAR(${DIA}, 'YYYY-MM-DD') AS dia,
        COALESCE(SUM(t.valor_bruto),  0) AS total_bruto,
        COALESCE(SUM(t.valor_modelo), 0) AS total_modelo,
        COALESCE(SUM(t.velvet_fee),   0) AS total_velvet,
        COALESCE(SUM(t.agency_fee),   0) AS total_agencia,
        COALESCE(SUM(${sqlParceiraFee('t')}), 0) AS total_parceira,
        COALESCE(SUM(t.taxa_gateway), 0) AS total_gateway
      FROM transacoes_agency t
      INNER JOIN modelos m ON m.id = t.modelo_id
      WHERE ${where}
      GROUP BY dia
      ORDER BY dia DESC
      LIMIT $${paramIdx} OFFSET $${paramIdx + 1}
    `, [...params, limit, offset]);

    // Anexa chargebacks por dia
    for (const row of rows) row.total_chargebacks = cbMap[row.dia] || 0;

    const t0 = totaisQ.rows[0];
    res.json({
      rows,
      totalPages: Math.ceil(totalLinhas / limit),
      page,
      totais: {
        bruto:       Number(t0.bruto),
        modelo:      Number(t0.modelo),
        velvet:      Number(t0.velvet),
        agency:      Number(t0.agency),
        parceira:    Number(t0.parceira),
        gateway:     Number(t0.gateway),
        chargebacks: Number(cbTotalQ.rows[0].chargebacks || 0),
      }
    });
  } catch (err) {
    console.error("Erro transações:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 13b. TRANSAÇÕES CARTÃO (Stripe, agrupadas por dia de compra + tipo) ==========

router.get("/transacoes-agency-cartao", async (req, res) => {
  try {
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 31
    );

    const modelo_id = req.query.modelo_id;
    const m = parseMes(req.query.mes);

    const DIA = `DATE(t.created_at AT TIME ZONE 'America/Sao_Paulo')`;

    // Stripe — inclui pago e chargeback, filtra por mês de compra
    let where = "m.verificada = true AND m.ativo = true AND t.gateway = 'stripe' AND t.status IN ('pago','chargeback')";
    const params = [];
    let pIdx = 1;
    if (modelo_id) { where += ` AND t.modelo_id = $${pIdx}`; params.push(modelo_id); pIdx++; }
    if (m) {
      where += ` AND EXTRACT(YEAR  FROM ${DIA}) = $${pIdx}
                 AND EXTRACT(MONTH FROM ${DIA}) = $${pIdx + 1}`;
      params.push(m.ano, m.mes);
      pIdx += 2;
    }

    // Todas as linhas do período (sem LIMIT) — base para totais e paginação
    const allRowsQ = await db.query(`
      SELECT
        TO_CHAR(${DIA}, 'YYYY-MM-DD') AS dia_compra,
        COALESCE(SUM(CASE WHEN t.status = 'pago'       THEN t.valor_bruto  ELSE 0 END), 0) AS total_bruto,
        COALESCE(SUM(CASE WHEN t.status = 'pago'       THEN t.valor_modelo ELSE 0 END), 0) AS total_modelo,
        COALESCE(SUM(CASE WHEN t.status = 'chargeback' THEN t.valor_bruto  ELSE 0 END), 0) AS chargeback_bruto,
        COALESCE(SUM(CASE WHEN t.status = 'chargeback' THEN t.valor_modelo ELSE 0 END), 0) AS chargeback_modelo,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.valor_bruto  ELSE 0 END), 0) AS pendente_bruto,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.valor_modelo ELSE 0 END), 0) AS pendente_modelo,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() THEN t.valor_bruto  ELSE 0 END), 0) AS liberado_bruto,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() THEN t.valor_modelo ELSE 0 END), 0) AS liberado_modelo,
        COALESCE(SUM(CASE WHEN t.status = 'pago'                                                                                              THEN t.taxa_gateway ELSE 0 END), 0) AS total_gateway,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.taxa_gateway ELSE 0 END), 0) AS pendente_gateway,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() THEN t.taxa_gateway ELSE 0 END), 0) AS liberado_gateway,
        COALESCE(SUM(CASE WHEN t.status = 'pago'                                                                                              THEN t.velvet_fee ELSE 0 END), 0) AS total_velvet,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.velvet_fee ELSE 0 END), 0) AS pendente_velvet,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() THEN t.velvet_fee ELSE 0 END), 0) AS liberado_velvet,
        COALESCE(SUM(CASE WHEN t.status = 'pago'                                                                                              THEN t.agency_fee ELSE 0 END), 0) AS total_agency,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.agency_fee ELSE 0 END), 0) AS pendente_agency,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() THEN t.agency_fee ELSE 0 END), 0) AS liberado_agency,
        COALESCE(SUM(CASE WHEN t.status = 'pago'                                                                                              THEN ${sqlParceiraFee('t')} ELSE 0 END), 0) AS total_parceira,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN ${sqlParceiraFee('t')} ELSE 0 END), 0) AS pendente_parceira,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW() THEN ${sqlParceiraFee('t')} ELSE 0 END), 0) AS liberado_parceira,
        TO_CHAR(MIN(CASE WHEN t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em > NOW()
          THEN DATE(t.disponivel_em AT TIME ZONE 'UTC') END), 'YYYY-MM-DD') AS proxima_liberacao
      FROM transacoes_agency t
      INNER JOIN modelos m ON m.id = t.modelo_id
      WHERE ${where}
      GROUP BY 1
      ORDER BY 1 DESC
    `, params);

    const allRows = allRowsQ.rows;
    const totalLinhas = allRows.length;

    // Paginação em JS sobre as linhas já retornadas
    const rows = allRows.slice(offset, offset + limit);

    // Liberações por (dia_compra, dia_lib) — só status=pago já liberadas
    const libRows = await db.query(`
      SELECT
        TO_CHAR(DATE(t.created_at AT TIME ZONE 'America/Sao_Paulo'), 'YYYY-MM-DD') AS dia_compra,
        TO_CHAR(DATE(t.disponivel_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')            AS dia_lib,
        COALESCE(SUM(t.valor_bruto),  0) AS lib_bruto,
        COALESCE(SUM(t.valor_modelo), 0) AS lib_modelo
      FROM transacoes_agency t
      INNER JOIN modelos m ON m.id = t.modelo_id
      WHERE ${where} AND t.status = 'pago' AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW()
      GROUP BY 1, 2
      ORDER BY 1 DESC, 2
    `, params);

    // libMap keyed por dia_compra
    const libMap = {};
    for (const r of libRows.rows) {
      if (!libMap[r.dia_compra]) libMap[r.dia_compra] = [];
      libMap[r.dia_compra].push({ data: r.dia_lib, bruto: Number(r.lib_bruto), modelo: Number(r.lib_modelo) });
    }
    for (const row of rows) {
      row.liberacoes = libMap[row.dia_compra] || [];
    }

    // Totais = soma de TODAS as linhas do período (sem LIMIT)
    const totais = { bruto: 0, modelo: 0, pendente_bruto: 0, pendente_modelo: 0, liberado_bruto: 0, liberado_modelo: 0, chargebacks: 0, gateway: 0, pendente_gateway: 0, liberado_gateway: 0, agency: 0, pendente_agency: 0, liberado_agency: 0, parceira: 0, pendente_parceira: 0, liberado_parceira: 0, velvet: 0, pendente_velvet: 0, liberado_velvet: 0 };
    for (const r of allRows) {
      totais.bruto            += Number(r.total_bruto);
      totais.modelo           += Number(r.total_modelo);
      totais.pendente_bruto   += Number(r.pendente_bruto);
      totais.pendente_modelo  += Number(r.pendente_modelo);
      totais.liberado_bruto   += Number(r.liberado_bruto);
      totais.liberado_modelo  += Number(r.liberado_modelo);
      totais.chargebacks      += Number(r.chargeback_modelo);
      totais.gateway          += Number(r.total_gateway);
      totais.pendente_gateway += Number(r.pendente_gateway);
      totais.liberado_gateway += Number(r.liberado_gateway);
      totais.agency           += Number(r.total_agency);
      totais.pendente_agency  += Number(r.pendente_agency);
      totais.liberado_agency  += Number(r.liberado_agency);
      totais.parceira          += Number(r.total_parceira);
      totais.pendente_parceira += Number(r.pendente_parceira);
      totais.liberado_parceira += Number(r.liberado_parceira);
      totais.velvet            += Number(r.total_velvet);
      totais.pendente_velvet   += Number(r.pendente_velvet);
      totais.liberado_velvet   += Number(r.liberado_velvet);
    }

    res.json({
      rows,
      totalPages: Math.ceil(totalLinhas / limit),
      page,
      totais,
    });
  } catch (err) {
    console.error("Erro transações cartão:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 13b. GANHOS — CONCILIAÇÃO ==========

router.get("/ganhos-conciliacao", async (req, res) => {
  try {
    const modelo_id = req.query.modelo_id || null;
    const m         = parseMes(req.query.mes);

    const DIA_SP    = `DATE(t.created_at AT TIME ZONE 'America/Sao_Paulo')`;
    const BASE_JOIN = `INNER JOIN modelos mo ON mo.id = t.modelo_id`;
    const BASE_COND = `mo.verificada = true AND mo.ativo = true`;

    // Filtro de modelo (reutilizado em todas as queries)
    const modP = [];
    let modF   = '';
    if (modelo_id) { modF = ' AND t.modelo_id = $1'; modP.push(modelo_id); }

    // Filtro de mês (por data de compra)
    const mesP = [...modP];
    let mesF   = '';
    let pi     = modP.length + 1;
    if (m) {
      mesF = ` AND EXTRACT(YEAR  FROM ${DIA_SP}) = $${pi}
               AND EXTRACT(MONTH FROM ${DIA_SP}) = $${pi + 1}`;
      mesP.push(m.ano, m.mes);
    }

    // Datas do mês selecionado
    const firstDayStr = m ? `${m.ano}-${String(m.mes).padStart(2,'0')}-01` : null;
    const lastDayStr  = m
      ? `${m.ano}-${String(m.mes).padStart(2,'0')}-${new Date(m.ano, m.mes, 0).getDate()}`
      : null;

    // 1. PIX — ganhos do mês (bruto + modelo + velvet + agency + gateway)
    const pixR = await db.query(`
      SELECT
        COALESCE(SUM(t.valor_bruto),  0) AS bruto,
        COALESCE(SUM(t.valor_modelo), 0) AS modelo,
        COALESCE(SUM(t.velvet_fee),   0) AS velvet,
        COALESCE(SUM(t.agency_fee),   0) AS agency,
        COALESCE(SUM(${sqlParceiraFee('t')}), 0) AS parceira,
        COALESCE(SUM(t.taxa_gateway), 0) AS gateway
      FROM transacoes_agency t ${BASE_JOIN}
      WHERE ${BASE_COND}${modF}
        AND t.gateway != 'stripe'
        AND t.status = 'pago'
        ${mesF}
    `, mesP);

    // 2. PIX — chargebacks do mês (tabela separada)
    const cbP = [...modP];
    let cbF   = '';
    let ci    = modP.length + 1;
    const cbCond = modelo_id ? `modelo_id = $1` : '1=1';
    if (m) {
      cbF = ` AND EXTRACT(YEAR  FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $${ci}
              AND EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $${ci + 1}`;
      cbP.push(m.ano, m.mes);
    }
    const cbR = await db.query(
      `SELECT COALESCE(SUM(valor), 0) AS total FROM chargebacks WHERE ${cbCond} AND gateway != 'cartao'${cbF}`,
      cbP
    );

    // 3. Stripe — ganhos do mês (bruto, modelo, pendentes, chargebacks)
    const stripeR = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN t.status = 'pago' THEN t.valor_bruto ELSE 0 END), 0) AS bruto,
        COALESCE(SUM(CASE WHEN t.status = 'pago' THEN t.valor_modelo ELSE 0 END), 0) AS modelo,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.valor_bruto  ELSE 0 END), 0) AS pendente_bruto,
        COALESCE(SUM(CASE WHEN t.status = 'pago' AND (t.disponivel_em > NOW() OR (t.disponivel_em IS NULL AND t.gateway = 'stripe')) THEN t.valor_modelo ELSE 0 END), 0) AS pendente_modelo,
        COALESCE(SUM(CASE WHEN t.status = 'chargeback' THEN t.valor_modelo ELSE 0 END), 0) AS chargebacks
      FROM transacoes_agency t ${BASE_JOIN}
      WHERE ${BASE_COND}${modF}
        AND t.gateway = 'stripe'
        AND t.status IN ('pago','chargeback')
        ${mesF}
    `, mesP);

    // Mês anterior ao selecionado
    let prevAno = null, prevMes = null;
    if (m) {
      prevMes = m.mes === 1 ? 12 : m.mes - 1;
      prevAno = m.mes === 1 ? m.ano - 1 : m.ano;
    }

    // 4a. Previsto do Mês Anterior para este mês — compras do mês passado com disponivel_em neste mês (total original)
    let pendAntBruto = 0, pendAntModelo = 0;
    if (m) {
      const paPi = modP.length + 1;
      const paR  = await db.query(`
        SELECT
          COALESCE(SUM(t.valor_bruto),  0) AS bruto,
          COALESCE(SUM(t.valor_modelo), 0) AS modelo
        FROM transacoes_agency t ${BASE_JOIN}
        WHERE ${BASE_COND}${modF}
          AND t.gateway = 'stripe'
          AND t.status = 'pago'
          AND t.disponivel_em IS NOT NULL
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $${paPi}::date
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $${paPi + 1}::date
          AND EXTRACT(YEAR  FROM ${DIA_SP}) = $${paPi + 2}
          AND EXTRACT(MONTH FROM ${DIA_SP}) = $${paPi + 3}
      `, [...modP, firstDayStr, lastDayStr, prevAno, prevMes]);
      pendAntBruto  = Number(paR.rows[0].bruto);
      pendAntModelo = Number(paR.rows[0].modelo);
    }

    // 4d. Já liberado neste mês proveniente do mês anterior
    let jaLibAntBruto = 0, jaLibAntModelo = 0;
    if (m) {
      const jaPi = modP.length + 1;
      const jaR  = await db.query(`
        SELECT
          COALESCE(SUM(t.valor_bruto),  0) AS bruto,
          COALESCE(SUM(t.valor_modelo), 0) AS modelo
        FROM transacoes_agency t ${BASE_JOIN}
        WHERE ${BASE_COND}${modF}
          AND t.gateway = 'stripe'
          AND t.status = 'pago'
          AND t.disponivel_em IS NOT NULL
          AND t.disponivel_em <= NOW()
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $${jaPi}::date
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $${jaPi + 1}::date
          AND EXTRACT(YEAR  FROM ${DIA_SP}) = $${jaPi + 2}
          AND EXTRACT(MONTH FROM ${DIA_SP}) = $${jaPi + 3}
      `, [...modP, firstDayStr, lastDayStr, prevAno, prevMes]);
      jaLibAntBruto  = Number(jaR.rows[0].bruto);
      jaLibAntModelo = Number(jaR.rows[0].modelo);
    }

    // 4b. Pendente Mês Atual com previsão este mês — compras deste mês, libera ainda neste mês
    let pendAtualBruto = 0, pendAtualModelo = 0;
    if (m) {
      const pbPi = modP.length + 1;
      const pbR  = await db.query(`
        SELECT
          COALESCE(SUM(t.valor_bruto),  0) AS bruto,
          COALESCE(SUM(t.valor_modelo), 0) AS modelo
        FROM transacoes_agency t ${BASE_JOIN}
        WHERE ${BASE_COND}${modF}
          AND t.gateway = 'stripe'
          AND t.status = 'pago'
          AND t.disponivel_em IS NOT NULL
          AND t.disponivel_em > NOW()
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $${pbPi}::date
          AND EXTRACT(YEAR  FROM ${DIA_SP}) = $${pbPi + 1}
          AND EXTRACT(MONTH FROM ${DIA_SP}) = $${pbPi + 2}
      `, [...modP, lastDayStr, m.ano, m.mes]);
      pendAtualBruto  = Number(pbR.rows[0].bruto);
      pendAtualModelo = Number(pbR.rows[0].modelo);
    }

    // 4c. Valores a liberar no mês — qualquer compra, disponivel_em neste mês, ainda não liberado
    let liberarBruto = 0, liberarModelo = 0;
    if (m) {
      const lcPi = modP.length + 1;
      const lcR  = await db.query(`
        SELECT
          COALESCE(SUM(t.valor_bruto),  0) AS bruto,
          COALESCE(SUM(t.valor_modelo), 0) AS modelo
        FROM transacoes_agency t ${BASE_JOIN}
        WHERE ${BASE_COND}${modF}
          AND t.gateway = 'stripe'
          AND t.status = 'pago'
          AND t.disponivel_em IS NOT NULL
          AND t.disponivel_em > NOW()
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $${lcPi}::date
          AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $${lcPi + 1}::date
      `, [...modP, firstDayStr, lastDayStr]);
      liberarBruto  = Number(lcR.rows[0].bruto);
      liberarModelo = Number(lcR.rows[0].modelo);
    }

    // 5. Stripe já liberado — disponivel_em já passou (filtra pelo mês se selecionado)
    let jaLiberadoBruto = 0, jaLiberadoModelo = 0, jaLiberadoVelvet = 0, jaLiberadoAgency = 0, jaLiberadoParceira = 0, jaLiberadoGateway = 0;
    {
      let jlCond = '';
      let jlParams = [...modP];
      if (m) {
        const jlPi = modP.length + 1;
        jlCond = ` AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $${jlPi}::date
                   AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $${jlPi + 1}::date`;
        jlParams.push(firstDayStr, lastDayStr);
      }
      const jlR = await db.query(`
        SELECT
          COALESCE(SUM(t.valor_bruto),  0) AS bruto,
          COALESCE(SUM(t.valor_modelo), 0) AS modelo,
          COALESCE(SUM(t.velvet_fee),   0) AS velvet,
          COALESCE(SUM(t.agency_fee),   0) AS agency,
          COALESCE(SUM(${sqlParceiraFee('t')}), 0) AS parceira,
          COALESCE(SUM(t.taxa_gateway), 0) AS gateway
        FROM transacoes_agency t ${BASE_JOIN}
        WHERE ${BASE_COND}${modF}
          AND t.gateway = 'stripe'
          AND t.status = 'pago'
          AND t.disponivel_em IS NOT NULL
          AND t.disponivel_em <= NOW()
          ${jlCond}
      `, jlParams);
      jaLiberadoBruto   = Number(jlR.rows[0].bruto);
      jaLiberadoModelo  = Number(jlR.rows[0].modelo);
      jaLiberadoVelvet  = Number(jlR.rows[0].velvet);
      jaLiberadoAgency  = Number(jlR.rows[0].agency);
      jaLiberadoParceira = Number(jlR.rows[0].parceira);
      jaLiberadoGateway = Number(jlR.rows[0].gateway);
    }

    // 6. Ganhos liberados totais = PIX + Stripe JÁ liberado neste mês (cresce conforme Stripe vai liberando)
    const ganhosLiberadosModelo  = Number(pixR.rows[0].modelo)  + jaLiberadoModelo;
    const ganhosLiberadosVelvet  = Number(pixR.rows[0].velvet)  + jaLiberadoVelvet;
    const ganhosLiberadosAgency  = Number(pixR.rows[0].agency)  + jaLiberadoAgency;
    const ganhosLiberadosParceira = Number(pixR.rows[0].parceira) + jaLiberadoParceira;
    const ganhosLiberadosGateway = Number(pixR.rows[0].gateway) + jaLiberadoGateway;

    res.json({
      pix: {
        bruto:       Number(pixR.rows[0].bruto),
        modelo:      Number(pixR.rows[0].modelo),
        chargebacks: Number(cbR.rows[0].total),
      },
      stripe: {
        bruto:              Number(stripeR.rows[0].bruto),
        modelo:             Number(stripeR.rows[0].modelo),
        chargebacks:        Number(stripeR.rows[0].chargebacks),
        pend_ant_bruto:     pendAntBruto,
        pend_ant_modelo:    pendAntModelo,
        ja_lib_ant_bruto:   jaLibAntBruto,
        ja_lib_ant_modelo:  jaLibAntModelo,
        pend_atual_bruto:   pendAtualBruto,
        pend_atual_modelo:  pendAtualModelo,
        liberar_bruto:      liberarBruto,
        liberar_modelo:     liberarModelo,
        ja_liberado_bruto:  jaLiberadoBruto,
        ja_liberado_modelo: jaLiberadoModelo,
      },
      ganhos_liberados_modelo:  ganhosLiberadosModelo,
      ganhos_liberados_velvet:  ganhosLiberadosVelvet,
      ganhos_liberados_agency:  ganhosLiberadosAgency,
      ganhos_liberados_parceira: ganhosLiberadosParceira,
      ganhos_liberados_gateway: ganhosLiberadosGateway,
    });

  } catch (err) {
    console.error("Erro ganhos conciliação:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 14. PASSWORD RESETS ==========

router.post("/password-reset", authAdmin, async (req, res) => {
  try {
    const { user_id, email, nova_senha } = req.body;

    if ((!user_id && !email) || !nova_senha) {
      return res.status(400).json({ erro: "Informe user_id ou email, e nova_senha" });
    }

    if (nova_senha.length < 6) {
      return res.status(400).json({ erro: "Senha deve ter no mínimo 6 caracteres" });
    }

    let uid = user_id;

    if (!uid && email) {
      const found = await db.query(
        "SELECT id FROM users WHERE LOWER(email) = $1",
        [email.trim().toLowerCase()]
      );

      if (!found.rows.length) {
        return res.status(404).json({ erro: "Nenhum usuário encontrado com esse e-mail" });
      }

      uid = found.rows[0].id;
    }

    const hash = await bcrypt.hash(nova_senha, 10);

    const upd = await db.query(
      "UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2 RETURNING id",
      [hash, uid]
    );

    if (!upd.rows.length) {
      return res.status(404).json({ erro: "Usuário não encontrado" });
    }

    await db.query(
      "INSERT INTO admin_seguranca_historico (admin_id, motivo) VALUES ($1, $2)",
      [req.user.id, `Reset de senha do user #${uid}${email ? ` (${email})` : ''}`]
    );

    res.json({ ok: true, mensagem: "Senha resetada com sucesso" });
  } catch (err) {
    console.error("Erro reset senha:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/password-resets", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20
    );

    const countQ = await db.query("SELECT COUNT(*) FROM password_resets");
    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(
      "SELECT * FROM password_resets ORDER BY criado_em DESC LIMIT $1 OFFSET $2",
      [limit, offset]
    );

    res.json({ rows, totalPages: Math.ceil(total / limit), page });
  } catch (err) {
    console.error("Erro password-resets:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});
// ========== 15. VIP SUBSCRIPTIONS ==========

router.get("/vips", async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, Number(req.query.page) || 1, Number(req.query.limit) || 20);
    const busca = req.query.busca || "";

    let where = "1=1";
    const params = [];

    if (busca) {
      where = "v.cliente_id::text = $1";
      params.push(busca);
    }

    // COUNT
    const countParams = busca ? [busca] : [];
    const countWhere = busca ? "v.cliente_id::text = $1" : "1=1";
    const countQ = await db.query(`
      SELECT COUNT(*) FROM vip_subscriptions v WHERE ${countWhere}
    `, countParams);
    const total = Number(countQ.rows[0].count);

    // DATA
    params.push(limit, offset);
    const paramIndex = busca ? 2 : 1;
    const { rows } = await db.query(`
      SELECT v.*, m.nome AS modelo_nome
      FROM vip_subscriptions v
      LEFT JOIN modelos m ON m.id = v.modelo_id
      WHERE ${where}
      ORDER BY v.created_at DESC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `, params);

    res.json({ rows, totalPages: Math.ceil(total / limit), page });
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.get("/vip-subscriptions/:id", async (req, res) => {
  try {
    const { rows } = await db.query("SELECT * FROM vip_subscriptions WHERE id = $1", [req.params.id]);
    if (!rows.length) return res.status(404).json({ erro: "Não encontrado" });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

router.put("/vip-subscriptions/:id", async (req, res) => {
  try {
    const { ativo, recorrente, valor_assinatura, valor_total, expiration_at } = req.body;
    const { rows } = await db.query(`
      UPDATE vip_subscriptions
      SET ativo = $1, recorrente = $2, valor_assinatura = $3, valor_total = $4, expiration_at = $5, updated_at = NOW()
      WHERE id = $6 RETURNING *
    `, [ativo, recorrente, valor_assinatura, valor_total, expiration_at, req.params.id]);
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ erro: "Erro interno" }); }
});

// Mês a que o saque pertence: mes_referencia (saques da contabilidade, p/ fechar o mês) ou o mês em que foi processado
const SAQUE_MES_SQL = `COALESCE(TO_CHAR(mes_referencia, 'YYYY-MM'), TO_CHAR(processado_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM'))`;
const SAQUE_SOLICITANTE = o => (o === 'contabilidade' ? 'Contabilidade' : 'Modelo');

// ========== 16. MODELO PAGAMENTOS ==========

// Calcula automaticamente mídias, assinaturas e chargebacks de um mês para o novo fluxo de fechamento
router.get("/modelo-pagamentos/calcular", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.query.modelo_id);
    const mes = req.query.mes; // YYYY-MM
    if (!modelo_id || !mes) return res.status(400).json({ erro: "modelo_id e mes obrigatórios" });

    const [ano, mesNum] = mes.split('-').map(Number);
    const mesDate = `${mes}-01`;

    // Checar se já existe pagamento fechado para este mês
    const jaFechadoRes = await db.query(
      `SELECT id, status FROM modelo_pagamentos WHERE modelo_id = $1 AND DATE_TRUNC('month', mes) = $2::date`,
      [modelo_id, mesDate]
    );

    const [midAssinRes, cbRes, saldoGeral, mdbRes, saqMesRes] = await Promise.all([
      // Mídias e assinaturas do mês (por data de disponibilidade ou criação)
      db.query(`
        SELECT
          COALESCE(SUM(valor_modelo) FILTER (WHERE tipo = 'midia'), 0)       AS midias,
          COALESCE(SUM(valor_modelo) FILTER (WHERE tipo = 'assinatura'), 0)  AS assinaturas,
          COALESCE(SUM(valor_modelo), 0)                                      AS total
        FROM transacoes_agency
        WHERE modelo_id = $1
          AND status = 'pago'
          AND ${SQL_FORA_DO_SAQUE}
          AND (gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW()))
          AND EXTRACT(YEAR  FROM CASE WHEN created_at AT TIME ZONE 'America/Sao_Paulo' >= '2026-06-24' THEN disponivel_em AT TIME ZONE 'America/Sao_Paulo' ELSE created_at AT TIME ZONE 'America/Sao_Paulo' END) = $2
          AND EXTRACT(MONTH FROM CASE WHEN created_at AT TIME ZONE 'America/Sao_Paulo' >= '2026-06-24' THEN disponivel_em AT TIME ZONE 'America/Sao_Paulo' ELSE created_at AT TIME ZONE 'America/Sao_Paulo' END) = $3
      `, [modelo_id, ano, mesNum]),

      // Chargebacks do mês
      db.query(`
        SELECT COALESCE(SUM(COALESCE(valor_modelo, valor)), 0) AS total, COUNT(*) AS qtd
        FROM chargebacks
        WHERE modelo_id = $1
          AND EXTRACT(YEAR  FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $2
          AND EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $3
      `, [modelo_id, ano, mesNum]),

      // Saldo total disponível do modelo
      db.query(`
        SELECT
          COALESCE(SUM(valor_modelo) FILTER (WHERE gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW())), 0) AS ganhos_disponiveis
        FROM transacoes_agency WHERE modelo_id = $1 AND status = 'pago' AND ${SQL_FORA_DO_SAQUE}
      `, [modelo_id]),

      // Dados bancários da modelo
      db.query(`
        SELECT mdb.tipo AS pgto_tipo, mdb.pix_chave, mdb.pix_tipo, mdb.banco, mdb.agencia, mdb.conta, mdb.titular_nome
        FROM modelo_dados_bancarios mdb
        WHERE mdb.modelo_id = $1 AND mdb.status = 'aprovado'
        LIMIT 1
      `, [modelo_id]),

      // Saques pagos no mês (com detalhes individuais)
      db.query(`
        SELECT id, valor, COALESCE(taxa_saque, 0) AS taxa_saque, origem,
          TO_CHAR(processado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') AS data_fmt
        FROM saques
        WHERE modelo_id = $1
          AND status = 'pago'
          AND ${SAQUE_MES_SQL} = $2
        ORDER BY processado_em
      `, [modelo_id, mes])
    ]);

    const pagosRes = await db.query(
      `SELECT ${pagosEfetivosSql('$1')} AS pagos`,
      [modelo_id]
    );
    const saquesRes = await db.query(
      `SELECT COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status IN ('pago','pendente')), 0) AS comprometidos FROM saques WHERE modelo_id = $1`,
      [modelo_id]
    );

    const midias       = Number(midAssinRes.rows[0].midias);
    const assinaturas  = Number(midAssinRes.rows[0].assinaturas);
    const total_geral  = Number(midAssinRes.rows[0].total);
    const chargebacks  = Number(cbRes.rows[0].total);
    // chargebacks já ficam fora do ganho (status != 'pago'): não subtrair de novo
    const valor_liquido = total_geral;
    const ganhosDisp   = Number(saldoGeral.rows[0].ganhos_disponiveis);
    const pagos        = Number(pagosRes.rows[0].pagos);
    const comprometidos = Number(saquesRes.rows[0].comprometidos);
    const saldo_disponivel = ganhosDisp - pagos - comprometidos;
    const saques_rows     = saqMesRes.rows.map(r => ({ ...r, solicitante: SAQUE_SOLICITANTE(r.origem) }));
    const saques_mes      = saques_rows.reduce((s, r) => s + Number(r.valor), 0);
    const saques_mes_qtd  = saques_rows.length;
    const taxas_saques_mes = saques_rows.reduce((s, r) => s + Number(r.taxa_saque || 0), 0);

    res.json({
      midias,
      assinaturas,
      total_geral,
      chargebacks,
      chargebacks_qtd: Number(cbRes.rows[0].qtd),
      valor_liquido,
      saldo_disponivel,
      saques_mes,
      saques_mes_qtd,
      taxas_saques_mes,
      saques_rows,
      ja_fechado: jaFechadoRes.rows[0] || null,
      dados_bancarios: mdbRes.rows[0] || null
    });
  } catch (err) {
    console.error("Erro modelo-pagamentos/calcular:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelo-pagamentos/ultimo-mes", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query("SELECT mes FROM modelo_pagamentos ORDER BY mes DESC LIMIT 1");
    res.json({ mes: rows[0]?.mes || null });
  } catch (err) {
    console.error("Erro modelo-pagamentos/ultimo-mes:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelo-pagamentos", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(
      req.query,
      Number(req.query.page) || 1,
      Number(req.query.limit) || 20
    );

    const modelo_id = req.query.modelo_id;
    const m = parseMes(req.query.mes);

    let where = "1=1";
    const params = [limit, offset];
    let idx = 3;

    if (modelo_id) {
      where += ` AND p.modelo_id = $${idx}`;
      params.push(modelo_id);
      idx++;
    }

    if (m) {
      where += ` AND EXTRACT(YEAR FROM p.mes) = $${idx} AND EXTRACT(MONTH FROM p.mes) = $${idx + 1}`;
      params.push(m.ano, m.mes);
      idx += 2;
    }

    let countWhere = "1=1";
    const countParams = [];
    let cidx = 1;

    if (modelo_id) {
      countWhere += ` AND p.modelo_id = $${cidx}`;
      countParams.push(modelo_id);
      cidx++;
    }

    if (m) {
      countWhere += ` AND EXTRACT(YEAR FROM p.mes) = $${cidx} AND EXTRACT(MONTH FROM p.mes) = $${cidx + 1}`;
      countParams.push(m.ano, m.mes);
      cidx += 2;
    }

    const countQ = await db.query(
      `SELECT COUNT(*) FROM modelo_pagamentos p WHERE ${countWhere}`,
      countParams
    );

    const total = Number(countQ.rows[0].count);

    const { rows } = await db.query(`
      SELECT p.*, m.nome AS modelo_nome, m.nome_exibicao
      FROM modelo_pagamentos p
      LEFT JOIN modelos m ON m.id = p.modelo_id
      WHERE ${where}
      ORDER BY p.created_at DESC
      LIMIT $1 OFFSET $2
    `, params);

    for (const row of rows) {
      // Comprovativo de transferência/PIX carregado pelo admin
      row.comprovativo_signed_url = row.recibo_url
        ? s3Privado.getSignedUrl("getObject", {
            Bucket: process.env.R2_BUCKET_PRIVATE,
            Key: row.recibo_url,
            Expires: 300
          })
        : null;

      // PDF de recibo gerado automaticamente ao marcar como pago
      row.recibo_pdf_signed_url = row.recibo_pdf_url
        ? s3Privado.getSignedUrl("getObject", {
            Bucket: process.env.R2_BUCKET_PRIVATE,
            Key: row.recibo_pdf_url,
            Expires: 300
          })
        : null;
    }

    res.json({
      rows,
      totalPages: Math.ceil(total / limit),
      page
    });
  } catch (err) {
    console.error("Erro modelo-pagamentos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelo-pagamentos/:id", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM modelo_pagamentos WHERE id = $1`,
      [req.params.id]
    );

    if (!rows.length) {
      return res.status(404).json({ erro: "Não encontrado" });
    }

    const row = rows[0];

    row.comprovativo_signed_url = row.recibo_url
      ? s3Privado.getSignedUrl("getObject", {
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: row.recibo_url,
          Expires: 300
        })
      : null;

    row.recibo_pdf_signed_url = row.recibo_pdf_url
      ? s3Privado.getSignedUrl("getObject", {
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: row.recibo_pdf_url,
          Expires: 300
        })
      : null;

    res.json(row);
  } catch (err) {
    console.error("Erro detalhe modelo-pagamentos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelos-select", async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT id, nome, nome_exibicao
      FROM modelos
      WHERE verificada = true
        AND ativo = true
      ORDER BY COALESCE(nome_exibicao, nome) ASC
    `);

    res.json(rows);
  } catch (err) {
    console.error("Erro ao buscar modelos do select:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/modelo-pagamentos", authAdmin, upload.single("recibo"), async (req, res) => {
  try {
    const {
      modelo_id,
      mes,
      total_midias,
      total_assinaturas,
      total_geral,
      comissao_velvet,
      valor_liquido,
      chargebacks,
      bonus,
      bonus_tipo
    } = req.body;

    if (!modelo_id || !mes) {
      return res.status(400).json({ erro: "modelo_id e mês obrigatórios" });
    }

    const modeloIdNum = Number(modelo_id);
    if (await modeloPagaPelaAgencia(db, modeloIdNum)) {
      return res.status(403).json({ erro: "Esta modelo é paga pela agência dela. Registre o pagamento para a agência." });
    }
    const midias = Number(total_midias || 0);
    const assinaturas = Number(total_assinaturas || 0);
    let total = Number(total_geral || 0);

    if (!total) {
      total = midias + assinaturas;
    }

    const mesDate = `${mes}-01`;

    const ganhosRes = await db.query(`
      SELECT
        COALESCE(SUM(valor_modelo) FILTER (WHERE gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW())), 0) AS ganhos_disponiveis,
        COALESCE(SUM(valor_modelo) FILTER (WHERE gateway = 'stripe' AND (disponivel_em IS NULL OR disponivel_em > NOW())), 0) AS ganhos_pendentes
      FROM transacoes_agency
      WHERE modelo_id = $1
        AND status = 'pago'
        AND ${SQL_FORA_DO_SAQUE}
    `, [modeloIdNum]);

    const pagosRes = await db.query(`
      SELECT ${pagosEfetivosSql('$1')} AS pagos
    `, [modeloIdNum]);

    const ganhosDisponiveis = Number(ganhosRes.rows[0].ganhos_disponiveis || 0);
    const pagos = Number(pagosRes.rows[0].pagos || 0);
    const saldo = ganhosDisponiveis - pagos;

    const force = req.body.force === '1' || req.body.force === true;
    const adminOverride = req.body.admin_override === '1' || req.body.admin_override === true;
    const adminOverrideObs = req.body.admin_override_obs || null;
    if (!force && total > saldo + 0.01) {
      return res.status(400).json({
        erro: `Saldo insuficiente para este pagamento. Saldo disponível: ${saldo.toFixed(2)}`
      });
    }

    let recibo_url = null;

    if (req.file) {
      try {
        const key = `recibos/${modeloIdNum}/${Date.now()}-${req.file.originalname}`;

        await s3Privado.putObject({
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: key,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        }).promise();

        recibo_url = key;
      } catch (uploadErr) {
        console.warn("Aviso: upload de comprovativo falhou (B2 não configurado?):", uploadErr.message);
        // Continua sem o ficheiro — pagamento é registado na mesma
      }
    }

    const comissao       = Number(comissao_velvet || 0);
    const liquido        = Number(valor_liquido   || 0);
    const chargebacksVal = Number(chargebacks     || 0);
    const bonusVal       = Number(bonus           || 0);
    const bonusTipoVal   = bonus_tipo === 'velvet' ? 'velvet' : 'saldo';

    // Buscar dados da modelo para o PDF
    const modeloDadosRes = await db.query(`
      SELECT
        m.nome AS modelo_nome, m.nome_exibicao,
        md.nome_completo, md.endereco, md.cidade, md.estado,
        mdb.titular_documento,
        u.email AS modelo_email,
        COALESCE(ag.percentual_plataforma, 0.20) AS pct_plataforma,
        COALESCE(ag.percentual_agencia, 0) AS pct_agencia,
        COALESCE((to_jsonb(ag)->>'percentual_parceira')::numeric, 0) AS pct_parceira,
        ag.nome AS agencia_nome
      FROM modelos m
      LEFT JOIN modelos_dados md ON md.modelo_id = m.id
      LEFT JOIN modelo_dados_bancarios mdb ON mdb.modelo_id = m.id
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN agencias ag ON ag.id = m.agencia_id
      WHERE m.id = $1
    `, [modeloIdNum]);
    const md = modeloDadosRes.rows[0] || {};

    const { rows } = await db.query(`
      INSERT INTO modelo_pagamentos
      (
        modelo_id, mes, total_midias, total_assinaturas, total_geral,
        status, recibo_url, comissao_velvet, valor_liquido, chargebacks, bonus, bonus_tipo,
        admin_override, admin_override_obs
      )
      VALUES ($1, $2, $3, $4, $5, 'pendente', $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
    `, [modeloIdNum, mesDate, midias, assinaturas, total,
        recibo_url, comissao, liquido, chargebacksVal, bonusVal, bonusTipoVal,
        adminOverride, adminOverrideObs]);

    const novoId = rows[0].id;

    // Gerar PDF do recibo na hora do registro
    let recibo_pdf_signed_url = null;
    try {
      const pctPlataforma = Number(md.pct_plataforma || 0.20);
      const pctAgencia    = Number(md.pct_agencia    || 0);
      const pctModelo     = 1 - pctPlataforma - pctAgencia - Number(md.pct_parceira || 0);
      const valorBruto    = pctModelo > 0 ? total / pctModelo : total;

      const saquesDoMesRes = await db.query(`
        SELECT id, valor, solicitado_em, processado_em, origem
        FROM saques
        WHERE modelo_id = $1
          AND status = 'pago'
          AND ${SAQUE_MES_SQL} = TO_CHAR($2::date, 'YYYY-MM')
        ORDER BY processado_em
      `, [modeloIdNum, mesDate]);

      const dadosPDF = {
        ...rows[0],
        ...md,
        valor_bruto:     valorBruto,
        taxa_plataforma: valorBruto * pctPlataforma,
        taxa_agencia:    valorBruto * pctAgencia,
        chargebacks:     chargebacksVal,
        comissao_velvet: valorBruto * pctPlataforma,
        valor_liquido:   total,
        pago_em:         null,
        saques_do_mes:   saquesDoMesRes.rows,
        saldo_atual:     await saldoAtualModelo(modeloIdNum)
      };
      const pdfBuffer = await gerarReciboPDF(dadosPDF);
      const pdfKey = `recibos/${modeloIdNum}/${novoId}-recibo.pdf`;

      await s3Privado.putObject({
        Bucket: process.env.R2_BUCKET_PRIVATE,
        Key: pdfKey,
        Body: pdfBuffer,
        ContentType: 'application/pdf'
      }).promise();

      await db.query(
        `UPDATE modelo_pagamentos SET recibo_pdf_url = $1 WHERE id = $2`,
        [pdfKey, novoId]
      );

      recibo_pdf_signed_url = s3Privado.getSignedUrl('getObject', {
        Bucket: process.env.R2_BUCKET_PRIVATE,
        Key: pdfKey,
        Expires: 300
      });
    } catch (pdfErr) {
      console.warn('Aviso: geração de PDF do recibo falhou:', pdfErr.message);
    }

    res.json({ ...rows[0], id: novoId, recibo_pdf_signed_url });
  } catch (err) {
    console.error("Erro criar pgto modelo:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/chargebacks-total-modelo", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.query.modelo_id);
    const ano       = Number(req.query.ano);
    const mes       = Number(req.query.mes);
    if (!modelo_id || !ano || !mes) return res.status(400).json({ erro: "modelo_id, ano e mes são obrigatórios" });

    const { rows } = await db.query(`
      SELECT COALESCE(SUM(COALESCE(valor_modelo, valor)), 0) AS total, COUNT(*) AS qtd
      FROM chargebacks
      WHERE modelo_id = $1
        AND EXTRACT(YEAR  FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $2
        AND EXTRACT(MONTH FROM criado_em AT TIME ZONE 'America/Sao_Paulo') = $3
    `, [modelo_id, ano, mes]);

    res.json({ total: Number(rows[0].total), qtd: Number(rows[0].qtd) });
  } catch (err) {
    console.error("Erro chargebacks-total-modelo:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/modelo-pagamentos/saldo/:modelo_id", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.params.modelo_id);

    if (!modelo_id) {
      return res.status(400).json({ erro: "modelo_id inválido" });
    }

    const ganhosRes = await db.query(`
      SELECT
        COALESCE(SUM(valor_modelo) FILTER (WHERE gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW())), 0) AS ganhos_disponiveis,
        COALESCE(SUM(valor_modelo) FILTER (WHERE gateway = 'stripe' AND (disponivel_em IS NULL OR disponivel_em > NOW())), 0) AS ganhos_pendentes
      FROM transacoes_agency
      WHERE modelo_id = $1
        AND status = 'pago'
        AND ${SQL_FORA_DO_SAQUE}
    `, [modelo_id]);

    const pagosRes = await db.query(`
      SELECT ${pagosEfetivosSql('$1')} AS pagos
    `, [modelo_id]);

    const saquesRes = await db.query(`
      SELECT
        COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status = 'pago'),     0) AS saques_pagos,
        COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status = 'pendente'), 0) AS saques_pendentes
      FROM saques
      WHERE modelo_id = $1
        AND status IN ('pago', 'pendente')
    `, [modelo_id]);

    const ganhosDisponiveis = Number(ganhosRes.rows[0].ganhos_disponiveis || 0);
    const ganhosPendentes   = Number(ganhosRes.rows[0].ganhos_pendentes || 0);
    const pagos             = Number(pagosRes.rows[0].pagos || 0);
    const saquesPagos       = Number(saquesRes.rows[0].saques_pagos || 0);
    const saquesPendentes   = Number(saquesRes.rows[0].saques_pendentes || 0);
    const saldo = ganhosDisponiveis - pagos - saquesPagos - saquesPendentes;

    res.json({
      ganhos: ganhosDisponiveis + ganhosPendentes,
      ganhos_disponiveis: ganhosDisponiveis,
      ganhos_pendentes: ganhosPendentes,
      pagos,
      saques_pagos:     saquesPagos,
      saques_pendentes: saquesPendentes,
      saldo
    });
  } catch (err) {
    console.error("Erro saldo modelo-pagamentos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ── Conciliação mensal: compara o que transacoes_agency mostra como pago vs o que modelo_pagamentos registrou
router.get("/conciliacao-modelo/:modelo_id", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.params.modelo_id);
    if (!modelo_id) return res.status(400).json({ erro: "modelo_id inválido" });

    // Busca todos os meses que têm pagamento registrado
    const pagamentosRes = await db.query(`
      SELECT
        mes,
        total_geral AS pago,
        status,
        pago_em
      FROM modelo_pagamentos
      WHERE modelo_id = $1
      ORDER BY mes DESC
    `, [modelo_id]);

    const resultados = await Promise.all(pagamentosRes.rows.map(async (mp) => {
      const ano  = new Date(mp.mes).getUTCFullYear();
      const mes  = new Date(mp.mes).getUTCMonth() + 1;

      const { rows } = await db.query(`
        SELECT
          ROUND(COALESCE(SUM(CASE WHEN status='pago' AND (gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW()))
                THEN valor_modelo ELSE 0 END), 0)::numeric, 2) AS total_transacoes
        FROM transacoes_agency
        WHERE modelo_id = $1
          AND EXTRACT(YEAR  FROM CASE WHEN disponivel_em IS NOT NULL THEN disponivel_em AT TIME ZONE 'America/Sao_Paulo' ELSE created_at AT TIME ZONE 'America/Sao_Paulo' END) = $2
          AND EXTRACT(MONTH FROM CASE WHEN disponivel_em IS NOT NULL THEN disponivel_em AT TIME ZONE 'America/Sao_Paulo' ELSE created_at AT TIME ZONE 'America/Sao_Paulo' END) = $3
      `, [modelo_id, ano, mes]);

      const total_transacoes = Number(rows[0].total_transacoes);
      const pago = Number(mp.pago);
      const diferenca = Number((total_transacoes - pago).toFixed(2));

      return {
        mes: mp.mes,
        status: mp.status,
        pago_em: mp.pago_em,
        total_transacoes,
        pago,
        diferenca,
        ok: Math.abs(diferenca) <= 1
      };
    }));

    res.json(resultados);
  } catch (err) {
    console.error("Erro conciliacao-modelo:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ── Auditoria Stripe ─────────────────────────────────────────────────────────
router.get("/auditoria-stripe", authAdmin, async (req, res) => {
  try {
    const [resumoQ, pendentesQ, orfaosQ, semDisponQ] = await Promise.all([

      // Resumo geral — somente a partir de 23/06/2026 (data de implementação do Stripe)
      db.query(`
        SELECT
          COUNT(*)  FILTER (WHERE gateway='stripe' AND status='pago')                                                          AS total_stripe,
          COUNT(*)  FILTER (WHERE gateway='stripe' AND status='pago' AND disponivel_em IS NOT NULL AND disponivel_em <= NOW()) AS liberados,
          COUNT(*)  FILTER (WHERE gateway='stripe' AND status='pago' AND (disponivel_em IS NULL OR disponivel_em > NOW()))     AS pendentes,
          COUNT(*)  FILTER (WHERE gateway='stripe' AND status='pago' AND disponivel_em IS NULL)                                AS sem_data,
          COALESCE(SUM(valor_bruto)  FILTER (WHERE gateway='stripe' AND status='pago' AND (disponivel_em IS NULL OR disponivel_em > NOW())), 0) AS bruto_pendente,
          COALESCE(SUM(valor_modelo) FILTER (WHERE gateway='stripe' AND status='pago' AND (disponivel_em IS NULL OR disponivel_em > NOW())), 0) AS modelo_pendente,
          COALESCE(SUM(valor_bruto)  FILTER (WHERE gateway='stripe' AND status='pago' AND disponivel_em IS NOT NULL AND disponivel_em <= NOW()), 0) AS bruto_liberado
        FROM transacoes_agency
        WHERE created_at >= '2026-06-23T00:00:00Z'
      `),

      // Pendentes agrupados por modelo — somente a partir de 23/06/2026
      db.query(`
        SELECT
          t.modelo_id,
          m.nome_exibicao AS modelo_nome,
          COUNT(*)                              AS qtd,
          COALESCE(SUM(t.valor_bruto),  0)      AS bruto_pendente,
          COALESCE(SUM(t.valor_modelo), 0)      AS modelo_pendente,
          MIN(t.disponivel_em) AT TIME ZONE 'America/Sao_Paulo' AS proxima_liberacao,
          MAX(t.disponivel_em) AT TIME ZONE 'America/Sao_Paulo' AS ultima_liberacao
        FROM transacoes_agency t
        JOIN modelos m ON m.id = t.modelo_id
        WHERE t.gateway = 'stripe'
          AND t.status = 'pago'
          AND (t.disponivel_em IS NULL OR t.disponivel_em > NOW())
          AND t.created_at >= '2026-06-23T00:00:00Z'
        GROUP BY t.modelo_id, m.nome_exibicao
        ORDER BY bruto_pendente DESC
      `),

      // Órfãos: pagamentos_cartao aprovados sem transacao_agency correspondente — somente a partir de 23/06/2026
      db.query(`
        SELECT
          pc.id,
          pc.stripe_payment_intent_id,
          pc.valor,
          pc.created_at AT TIME ZONE 'America/Sao_Paulo' AS created_brt,
          pc.modelo_id,
          m.nome_exibicao AS modelo_nome
        FROM pagamentos_cartao pc
        LEFT JOIN transacoes_agency ta ON ta.stripe_payment_intent_id = pc.stripe_payment_intent_id
        LEFT JOIN modelos m ON m.id = pc.modelo_id
        WHERE pc.gateway = 'stripe'
          AND pc.status = 'pago'
          AND ta.id IS NULL
          AND pc.created_at >= '2026-06-23T00:00:00Z'
        ORDER BY pc.created_at DESC
        LIMIT 50
      `),

      // Transações Stripe sem disponivel_em — somente a partir de 23/06/2026
      db.query(`
        SELECT COUNT(*) AS qtd, COALESCE(SUM(valor_bruto), 0) AS bruto
        FROM transacoes_agency
        WHERE gateway = 'stripe' AND status = 'pago' AND disponivel_em IS NULL
          AND created_at >= '2026-06-23T00:00:00Z'
      `)
    ]);

    res.json({
      resumo:    resumoQ.rows[0],
      pendentes: pendentesQ.rows,
      orfaos:    orfaosQ.rows,
      sem_data:  semDisponQ.rows[0]
    });
  } catch (err) {
    console.error("Erro auditoria stripe:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ── Justificativas de divergência de conciliação ─────────────────────────────
router.get("/conciliacao-justificativas/:modelo_id", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.params.modelo_id);
    if (!modelo_id) return res.status(400).json({ erro: "modelo_id inválido" });
    const { rows } = await db.query(
      `SELECT mes, justificativa, updated_at FROM conciliacao_justificativas WHERE modelo_id = $1`,
      [modelo_id]
    );
    // Retorna objeto keyed por mes para fácil lookup
    const map = {};
    for (const r of rows) map[r.mes] = { justificativa: r.justificativa, updated_at: r.updated_at };
    res.json(map);
  } catch (err) {
    console.error("Erro buscar justificativas:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/conciliacao-justificativas", authAdmin, async (req, res) => {
  try {
    const { modelo_id, mes, justificativa } = req.body;
    if (!modelo_id || !mes || !justificativa?.trim())
      return res.status(400).json({ erro: "modelo_id, mes e justificativa são obrigatórios" });
    const { rows } = await db.query(`
      INSERT INTO conciliacao_justificativas (modelo_id, mes, justificativa, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (modelo_id, mes) DO UPDATE
        SET justificativa = EXCLUDED.justificativa, updated_at = NOW()
      RETURNING *
    `, [Number(modelo_id), mes, justificativa.trim()]);
    res.json(rows[0]);
  } catch (err) {
    console.error("Erro salvar justificativa:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ── Backfill: liga transações de cartão antigas (sem stripe_payment_intent_id)
//    aos PaymentIntents reais do Stripe, usando a metadata (cliente_id/modelo_id)
//    gravada na criação do pagamento, e preenche o disponivel_em real.
//    Rodar manualmente quando necessário — não é automático.
router.post("/transacoes-agency/backfill-stripe", authAdmin, async (req, res) => {
  try {
    const dias = Number(req.query.dias || 90);
    const desde = Math.floor(Date.now() / 1000) - dias * 86400;

    let atualizadas = 0;
    let semMatch = 0;
    let semMetadata = 0;
    let totalVerificadas = 0;

    for await (const pi of stripe.paymentIntents.list({
      created: { gte: desde },
      limit: 100,
      expand: ["data.latest_charge.balance_transaction"]
    })) {
      totalVerificadas++;

      if (pi.status !== "succeeded") continue;

      const cliente_id = Number(pi.metadata?.cliente_id);
      const modelo_id = Number(pi.metadata?.modelo_id);

      if (!Number.isInteger(cliente_id) || !Number.isInteger(modelo_id)) {
        semMetadata++;
        continue;
      }

      const bt = pi.latest_charge?.balance_transaction;
      if (!bt || !bt.available_on) {
        semMatch++;
        continue;
      }

      const valorAprox = pi.amount / 100;
      const dataCriacao = new Date(pi.created * 1000);

      const match = await db.query(
        `SELECT id FROM transacoes_agency
         WHERE cliente_id = $1
           AND modelo_id = $2
           AND status = 'pago'
           AND stripe_payment_intent_id IS NULL
           AND ABS(valor_bruto - $3) < 0.10
           AND created_at BETWEEN $4::timestamptz - INTERVAL '2 days' AND $4::timestamptz + INTERVAL '2 days'
         ORDER BY ABS(EXTRACT(EPOCH FROM (created_at - $4::timestamptz)))
         LIMIT 1`,
        [cliente_id, modelo_id, valorAprox, dataCriacao]
      );

      if (!match.rowCount) {
        semMatch++;
        continue;
      }

      await db.query(
        `UPDATE transacoes_agency
         SET stripe_payment_intent_id = $1, gateway = 'stripe', disponivel_em = $2
         WHERE id = $3`,
        [pi.id, new Date(bt.available_on * 1000), match.rows[0].id]
      );
      atualizadas++;
    }

    res.json({ totalVerificadas, atualizadas, semMatch, semMetadata });
  } catch (err) {
    console.error("Erro backfill-stripe:", err);
    res.status(500).json({ erro: "Erro interno", detalhe: err.message });
  }
});

// ── Helper: gerar PDF do recibo com PDFKit ──
async function saldoAtualModelo(modeloId) {
  const [g, pg, sq] = await Promise.all([
    db.query(`SELECT COALESCE(SUM(valor_modelo) FILTER (WHERE gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW())), 0) AS v FROM transacoes_agency WHERE modelo_id = $1 AND status = 'pago' AND ${SQL_FORA_DO_SAQUE}`, [modeloId]),
    db.query(`SELECT ${pagosEfetivosSql('$1')} AS v`, [modeloId]),
    db.query(`SELECT COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status IN ('pago','pendente')), 0) AS v FROM saques WHERE modelo_id = $1`, [modeloId])
  ]);
  return Number(g.rows[0].v) - Number(pg.rows[0].v) - Number(sq.rows[0].v);
}

function gerarReciboPDF(p) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fmtBRL = v => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const W = 495;
    const reciboNum = String(p.id).padStart(6, '0');
    const dataEmissao = (p.pago_em ? new Date(p.pago_em) : new Date()).toLocaleDateString('pt-BR');
    const dataPagamento = p.pago_em ? new Date(p.pago_em).toLocaleDateString('pt-BR') : dataEmissao;
    const mesRefRaw = new Date(p.mes).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const mesRef = mesRefRaw.charAt(0).toUpperCase() + mesRefRaw.slice(1);
    const nomeCompleto = p.nome_completo || p.nome_exibicao || p.modelo_nome || `Modelo #${p.modelo_id}`;
    const cpf = p.titular_documento || '—';
    const endereco = [p.endereco, p.cidade, p.estado].filter(Boolean).join(', ') || '—';
    const modeloShare    = Number(p.total_geral      || 0);
    const taxaPlataforma = Number(p.taxa_plataforma  || p.comissao_velvet || 0);
    const taxaAgencia    = Number(p.taxa_agencia     || 0);
    const chargebacksVal = Number(p.chargebacks      || 0);
    const valorBruto     = Number(p.valor_bruto      || (modeloShare + taxaPlataforma + taxaAgencia));
    const liquido        = Number(p.total_geral      || 0); // chargebacks já estão fora do bruto
    const pctAgenciaPct  = Number(p.pct_agencia_pct  || 0);
    // alias para retrocompatibilidade
    const comissao = taxaPlataforma;

    const pgtoTipoPDF = (p.pgto_tipo || '').toLowerCase() || (p.pix_chave ? 'pix' : p.banco ? 'transferencia' : null);
    let tipoPagamento = '—';
    if (pgtoTipoPDF === 'pix') tipoPagamento = `PIX — ${(p.pix_tipo || '').toUpperCase()}: ${p.pix_chave || '—'}`;
    else if (pgtoTipoPDF === 'transferencia') tipoPagamento = `TED — Banco: ${p.banco || '—'} | Ag: ${p.agencia || '—'} | Conta: ${p.conta || '—'}`;

    // ── Cabeçalho roxo ──
    doc.rect(50, 50, W, 55).fill('#7B2CFF');
    doc.fillColor('white').fontSize(16).font('Helvetica-Bold').text('VELVET ENTERTAINMENT LTDA', 65, 62);
    doc.fontSize(9).font('Helvetica').text('CNPJ: 66.615.892/0001-43  •  contato@velvet.lat', 65, 82);
    doc.fillColor('black');

    // ── Título + número ──
    doc.moveDown(3.5);
    doc.fontSize(18).font('Helvetica-Bold').text('RECIBO DE PAGAMENTO', 50, 125, { width: W, align: 'center' });
    doc.fontSize(10).font('Helvetica').fillColor('#555')
      .text(`Nº ${reciboNum}  •  Emitido em ${dataEmissao}  •  Referência: ${mesRef}`, 50, 148, { width: W, align: 'center' });
    doc.fillColor('black');

    // ── Linha divisória ──
    doc.moveTo(50, 168).lineTo(545, 168).strokeColor('#7B2CFF').lineWidth(1.5).stroke();

    // ── Dados beneficiário ──
    doc.rect(50, 178, W, 90).fill('#f9f5ff').stroke('#e0d4ff');
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#7B2CFF').text('BENEFICIÁRIO', 65, 188);
    doc.fillColor('#222').fontSize(10).font('Helvetica-Bold').text(nomeCompleto, 65, 200);
    doc.fontSize(9).font('Helvetica')
      .text(`CPF/Doc: ${cpf}`, 65, 215)
      .text(`Endereço: ${endereco}`, 65, 228)
      .text(`ID Modelo: #${p.modelo_id}`, 65, 241);

    // ── Emissor (lado direito) ──
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#7B2CFF').text('EMISSOR', 320, 188);
    doc.fillColor('#222').fontSize(9).font('Helvetica')
      .text('Velvet Entertainment Ltda', 320, 200)
      .text('CNPJ: 66.615.892/0001-43', 320, 213)
      .text('R Cel José Eusébio, 95 casa 13', 320, 226)
      .text('Higienópolis — São Paulo/SP', 320, 239)
      .text('CEP 01.239-030', 320, 252);
    doc.fillColor('black');

    // ── Tabela de itens ──
    const tY = 280;
    doc.rect(50, tY, W, 20).fill('#7B2CFF');
    doc.fillColor('white').fontSize(9).font('Helvetica-Bold')
      .text('DESCRIÇÃO', 65, tY + 6)
      .text('PERÍODO', 310, tY + 6)
      .text('VALOR BRUTO', 430, tY + 6, { width: 100, align: 'right' });
    doc.fillColor('black');

    let rowY = tY + 20;
    const linhas = [];
    if (Number(p.total_midias) > 0) linhas.push({ desc: 'Receitas brutas — Mídias', valor: Number(p.total_midias) });
    if (Number(p.total_assinaturas) > 0) linhas.push({ desc: 'Receitas brutas — Assinaturas', valor: Number(p.total_assinaturas) });
    if (!linhas.length) linhas.push({ desc: 'Receitas brutas — Plataforma Velvet', valor: modeloShare });

    linhas.forEach((l, i) => {
      if (i % 2 === 0) doc.rect(50, rowY, W, 20).fill('#f9f5ff');
      doc.fillColor('#222').fontSize(9).font('Helvetica')
        .text(l.desc, 65, rowY + 5)
        .text(mesRef, 310, rowY + 5)
        .text(fmtBRL(l.valor), 430, rowY + 5, { width: 100, align: 'right' });
      rowY += 20;
    });

    // ── Breakdown financeiro ──
    const bY = rowY + 10;

    // calcular altura dinâmica conforme linhas visíveis
    let bLinhas = 1; // valor bruto sempre
    const bH = 18 + bLinhas * 16 + 24; // header + linhas + separador + total

    doc.rect(310, bY, W - 260, bH).fill('#f9f5ff').stroke('#e0d4ff');

    let bLineY = bY + 8;
    doc.fontSize(9).font('Helvetica').fillColor('#555');

    // Valor bruto
    doc.text('Valor bruto:', 320, bLineY)
       .text(fmtBRL(modeloShare), 430, bLineY, { width: 110, align: 'right' });
    bLineY += 16;

    // Separador + total líquido
    doc.moveTo(320, bLineY + 2).lineTo(540, bLineY + 2).strokeColor('#7B2CFF').lineWidth(0.8).stroke();
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#7B2CFF')
      .text('VALOR LÍQUIDO PAGO:', 320, bLineY + 8)
      .text(fmtBRL(liquido), 430, bLineY + 8, { width: 110, align: 'right' });
    doc.fillColor('black');

    const bBoxBottom = bLineY + 30;

    // ── Dados do pagamento ──
    const pY = bBoxBottom + 10;
    doc.rect(50, pY, W, 45).fill('#f0fff4').stroke('#c3e6cb');
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#27a745').text('DADOS DO PAGAMENTO', 65, pY + 7);
    doc.fillColor('#222').fontSize(9).font('Helvetica')
      .text(`Data de Emissão: ${dataEmissao}`, 65, pY + 20)
      .text(`Forma: ${tipoPagamento}`, 65, pY + 33);
    doc.fillColor('black');

    // ── Saques do mês (se houver) ──
    let cursorY = pY + 65;
    const saquesMes = Array.isArray(p.saques_do_mes) ? p.saques_do_mes : [];
    if (saquesMes.length > 0) {
      const saqY = cursorY;
      doc.rect(50, saqY, W, 20).fill('#7B2CFF');
      doc.fillColor('white').fontSize(9).font('Helvetica-Bold')
        .text('DATA DO SAQUE', 65, saqY + 6)
        .text('SAQUE', 150, saqY + 6)
        .text('SOLICITADO POR', 230, saqY + 6)
        .text('VALOR TRANSFERIDO', 380, saqY + 6, { width: 160, align: 'right' });
      doc.fillColor('black');

      let saqRowY = saqY + 20;
      let totalSacado = 0;
      saquesMes.forEach((sq, i) => {
        if (i % 2 === 0) doc.rect(50, saqRowY, W, 18).fill('#f9f5ff');
        const dataSaque = sq.processado_em
          ? new Date(sq.processado_em).toLocaleDateString('pt-BR')
          : new Date(sq.solicitado_em).toLocaleDateString('pt-BR');
        doc.fillColor('#222').fontSize(9).font('Helvetica')
          .text(dataSaque, 65, saqRowY + 4)
          .text(`Saque ${i + 1} (#${String(sq.id).padStart(6,'0')})`, 150, saqRowY + 4)
          .text(SAQUE_SOLICITANTE(sq.origem), 230, saqRowY + 4)
          .text(fmtBRL(sq.valor), 380, saqRowY + 4, { width: 160, align: 'right' });
        totalSacado += Number(sq.valor || 0);
        saqRowY += 18;
      });

      // Total sacado
      doc.moveTo(50, saqRowY + 2).lineTo(545, saqRowY + 2).strokeColor('#7B2CFF').lineWidth(0.8).stroke();
      doc.fontSize(10).font('Helvetica-Bold').fillColor('#7B2CFF')
        .text('TOTAL SACADO NO MÊS:', 65, saqRowY + 8)
        .text(fmtBRL(totalSacado), 380, saqRowY + 8, { width: 160, align: 'right' });
      doc.fillColor('black');

      // Saldo final disponível
      const saldoFinal = p.saldo_atual != null ? Number(p.saldo_atual) : liquido - totalSacado;
      const sfY = saqRowY + 34;
      doc.rect(50, sfY, W, 32).fill(saldoFinal > 0 ? '#f0fff4' : '#fff5f5').stroke(saldoFinal > 0 ? '#c3e6cb' : '#fecaca');
      doc.fontSize(9).font('Helvetica').fillColor('#555').text('Saldo líquido do mês:', 65, sfY + 7);
      doc.text(fmtBRL(liquido), 380, sfY + 7, { width: 160, align: 'right' });
      doc.text('Total sacado no mês:', 65, sfY + 19).fillColor('#555');
      doc.text(`- ${fmtBRL(totalSacado)}`, 380, sfY + 19, { width: 160, align: 'right' });
      doc.fontSize(11).font('Helvetica-Bold').fillColor(saldoFinal > 0 ? '#27a745' : '#ef4444')
        .text('SALDO FINAL DISPONÍVEL:', 65, sfY + 32);
      doc.text(fmtBRL(saldoFinal), 380, sfY + 32, { width: 160, align: 'right' });
      doc.fillColor('black');

      cursorY = sfY + 54;
    }

    // ── Rodapé ──
    const fY = cursorY;
    doc.moveTo(50, fY).lineTo(545, fY).strokeColor('#ddd').lineWidth(0.5).stroke();
    doc.fontSize(8).fillColor('#888').font('Helvetica')
      .text('Este documento comprova o repasse de receitas geradas na plataforma Velvet.', 50, fY + 8, { width: W, align: 'center' })
      .text('Velvet Entertainment Ltda — CNPJ: 66.615.892/0001-43 — São Paulo/SP', 50, fY + 20, { width: W, align: 'center' })
      .text(`Documento gerado automaticamente em ${dataEmissao}`, 50, fY + 32, { width: W, align: 'center' });

    doc.end();
  });
}

router.post("/modelo-pagamentos/:id/pagar", authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { comissao_velvet, valor_liquido } = req.body;

    // 1. Buscar todos os dados do pagamento + modelo + agência
    const { rows } = await db.query(`
      SELECT
        mp.*,
        m.nome AS modelo_nome, m.nome_exibicao,
        md.nome_completo, md.endereco, md.cidade, md.estado,
        mdb.tipo AS pgto_tipo, mdb.pix_tipo, mdb.pix_chave,
        mdb.banco, mdb.agencia AS banco_agencia, mdb.conta, mdb.conta_tipo, mdb.titular_documento,
        u.email AS modelo_email,
        au.email AS admin_email,
        COALESCE(ag.percentual_agencia, 0)    AS pct_agencia,
        COALESCE((to_jsonb(ag)->>'percentual_parceira')::numeric, 0) AS pct_parceira,
        COALESCE(ag.percentual_plataforma, 0.20) AS pct_plataforma,
        ag.nome AS agencia_nome
      FROM modelo_pagamentos mp
      LEFT JOIN modelos m ON m.id = mp.modelo_id
      LEFT JOIN modelos_dados md ON md.modelo_id = mp.modelo_id
      LEFT JOIN modelo_dados_bancarios mdb ON mdb.modelo_id = mp.modelo_id AND mdb.status = 'aprovado'
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN users au ON au.id = $2
      LEFT JOIN agencias ag ON ag.id = m.agencia_id
      WHERE mp.id = $1
    `, [id, req.user.id]);

    if (!rows.length) return res.status(404).json({ erro: 'Pagamento não encontrado' });

    const p = rows[0];

    // ── Breakdown financeiro ────────────────────────────────────────────
    // total_geral = valor_modelo_share (saldo líquido já sem taxas)
    // valor_bruto = gross que os clientes pagaram pelo conteúdo da modelo
    const pctPlataforma = Number(p.pct_plataforma || 0.20);   // sempre 20%
    const pctAgencia    = Number(p.pct_agencia    || 0);       // 0 se sem agência
    const pctModelo     = 1 - pctPlataforma - pctAgencia - Number(p.pct_parceira || 0); // ex: 0.70 ou 0.80

    const modeloShare  = Number(p.total_geral || 0);           // saldo líquido da modelo
    const valorBruto   = pctModelo > 0 ? modeloShare / pctModelo : modeloShare;
    const taxaPlataforma = valorBruto * pctPlataforma;          // 20% do bruto
    const taxaAgencia    = valorBruto * pctAgencia;             // % da agência (0 se sem agência)
    const chargebacksVal = Number(p.chargebacks || 0);          // deduções manuais
    const comissao       = taxaPlataforma;                      // alias para compatibilidade
    const liquido        = modeloShare;                         // chargebacks já estão fora do bruto

    // 2. Usar PDF já gerado no registro — ou gerar agora se não existir (fallback)
    let pdfBuffer = null;
    let pdfKey = p.recibo_pdf_url || null;

    if (pdfKey) {
      // Baixa PDF existente para usar no email
      try {
        const obj = await s3Privado.getObject({
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: pdfKey
        }).promise();
        pdfBuffer = obj.Body;
      } catch (dlErr) {
        console.warn('Aviso: download do PDF existente falhou, regerando:', dlErr.message);
        pdfKey = null;
      }
    }

    if (!pdfKey) {
      // Fallback: gera PDF agora (caso o registro não tenha gerado)
      const saqFallbackRes = await db.query(`
        SELECT id, valor, solicitado_em, processado_em, origem
        FROM saques
        WHERE modelo_id = $1 AND status = 'pago'
          AND ${SAQUE_MES_SQL} = TO_CHAR($2::date, 'YYYY-MM')
        ORDER BY processado_em
      `, [p.modelo_id, p.mes]);

      const dadosPDF = {
        ...p,
        valor_bruto:     valorBruto,
        taxa_plataforma: taxaPlataforma,
        taxa_agencia:    taxaAgencia,
        chargebacks:     chargebacksVal,
        comissao_velvet: comissao,
        valor_liquido:   liquido,
        pago_em:         new Date(),
        saques_do_mes:   saqFallbackRes.rows,
        saldo_atual:     await saldoAtualModelo(p.modelo_id)
      };
      pdfBuffer = await gerarReciboPDF(dadosPDF);
      try {
        pdfKey = `recibos/${p.modelo_id}/${id}-recibo.pdf`;
        await s3Privado.putObject({
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: pdfKey,
          Body: pdfBuffer,
          ContentType: 'application/pdf'
        }).promise();
      } catch (uploadErr) {
        console.warn('Aviso: upload do PDF falhou:', uploadErr.message);
        pdfKey = null;
      }
    }

    // 4. Atualizar DB com todos os campos de compliance
    //    recibo_pdf_url = PDF gerado; recibo_url = comprovativo carregado (não tocar)
    await db.query(`
      UPDATE modelo_pagamentos
      SET
        status          = 'pago',
        pago_em         = NOW(),
        comissao_velvet = $2,
        taxa_agencia    = $3,
        chargebacks     = $4,
        valor_liquido   = $5,
        admin_id        = $6,
        pago_por        = $7,
        recibo_pdf_url  = COALESCE($8, recibo_pdf_url)
      WHERE id = $1
    `, [id, taxaPlataforma, taxaAgencia, chargebacksVal, liquido,
        req.user.id, p.admin_email || `admin#${req.user.id}`, pdfKey]);

    // 5. Registar no histórico de recibos
    try {
      const reciboNum = String(p.id).padStart(6, '0');
      await db.query(
        `INSERT INTO recibos_pagamento (pagamento_id, modelo_id, numero_recibo) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [p.id, p.modelo_id, reciboNum]
      );
    } catch (_) {}

    // 6. Enviar email à modelo com PDF em anexo
    if (p.modelo_email) {
      try {
        const mesRefRaw = new Date(p.mes).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        const mesRef = mesRefRaw.charAt(0).toUpperCase() + mesRefRaw.slice(1);
        const fmtBRL = v => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const nomeModelo = p.nome_completo || p.nome_exibicao || p.modelo_nome || 'Modelo';
        const reciboNum = String(p.id).padStart(6, '0');

        await _resendPagamentos.emails.send({
          from: 'Velvet <contato@velvet.lat>',
          to: p.modelo_email,
          subject: `💜 Recibo de pagamento — ${mesRef}`,
          html: `
            <div style="font-family:Arial,Helvetica,sans-serif;background:#f0ebfa;padding:32px 16px;color:#2d1f3d;">
              <div style="max-width:600px;margin:0 auto;">
                <div style="background:linear-gradient(135deg,#7B2CFF 0%,#a94cff 100%);border-radius:14px 14px 0 0;padding:20px 32px;text-align:center;">
                  <span style="color:#fff;font-size:20px;font-weight:800;letter-spacing:1px;">💜 Velvet</span>
                </div>
                <div style="background:#fff;padding:32px;border-radius:0 0 14px 14px;border:1px solid #e5d9ff;border-top:none;">
                  <h2 style="color:#7B2CFF;margin:0 0 16px;">Olá, ${nomeModelo}!</h2>
                  <p style="margin:0 0 16px;line-height:1.6;">O seu pagamento referente a <strong>${mesRef}</strong> foi processado. Segue o recibo em anexo.</p>
                  <table style="width:100%;border-collapse:collapse;margin:20px 0;font-size:14px;">
                    <tr style="background:#f9f5ff;">
                      <td style="padding:10px 14px;font-weight:600;color:#7B2CFF;">Recibo Nº</td>
                      <td style="padding:10px 14px;">#${reciboNum}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 14px;font-weight:600;color:#7B2CFF;">Referência</td>
                      <td style="padding:10px 14px;">${mesRef}</td>
                    </tr>
                    <tr style="background:#f9f5ff;">
                      <td style="padding:10px 14px;font-weight:600;color:#7B2CFF;">Valor bruto</td>
                      <td style="padding:10px 14px;">${fmtBRL(valorBruto)}</td>
                    </tr>
                    ${comissao > 0 ? `
                    <tr>
                      <td style="padding:10px 14px;font-weight:600;color:#7B2CFF;">Comissão Velvet</td>
                      <td style="padding:10px 14px;">- ${fmtBRL(comissao)}</td>
                    </tr>` : ''}
                    <tr style="background:#f0fff4;">
                      <td style="padding:12px 14px;font-weight:700;color:#27a745;font-size:15px;">Valor recebido</td>
                      <td style="padding:12px 14px;font-weight:700;color:#27a745;font-size:15px;">${fmtBRL(liquido)}</td>
                    </tr>
                  </table>
                  <p style="margin:16px 0 0;font-size:13px;color:#888;">Guarde este recibo para os seus registos fiscais. Em caso de dúvidas, contacte <a href="mailto:contato@velvet.lat" style="color:#7B2CFF;">contato@velvet.lat</a></p>
                  <div style="margin-top:28px;padding-top:18px;border-top:1px solid #f0ebfa;text-align:center;">
                    <p style="margin:0 0 4px;color:#6b5a7d;">Equipe Velvet 💜</p>
                  </div>
                </div>
              </div>
            </div>
          `,
          attachments: [{
            filename: `recibo-velvet-${reciboNum}.pdf`,
            content: pdfBuffer.toString('base64')
          }]
        });
      } catch (emailErr) {
        console.warn('Email de recibo não enviado:', emailErr.message);
        // Não falha o pagamento se o email falhar
      }
    }

    // Gerar URL assinada do PDF para abrir directamente no frontend
    const recibo_pdf_signed_url = pdfKey
      ? s3Privado.getSignedUrl("getObject", {
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: pdfKey,
          Expires: 300
        })
      : null;

    res.json({ ok: true, id: Number(id), recibo_pdf_signed_url });
  } catch (err) {
    console.error("Erro pagar modelo-pagamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ===== RECIBO DE PAGAMENTO =====
router.get("/modelo-pagamentos/:id/recibo", authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const baseUrl = `${req.protocol}://${req.get('host')}`;

    const { rows } = await db.query(`
      SELECT mp.id, mp.modelo_id, mp.mes, mp.total_midias, mp.total_assinaturas,
             mp.total_geral, mp.status, mp.pago_em,
             mp.comissao_velvet, mp.taxa_agencia, mp.chargebacks, mp.valor_liquido,
             mp.bonus, mp.bonus_tipo,
             m.nome AS modelo_nome, m.nome_exibicao,
             md.nome_completo, md.endereco, md.cidade, md.estado,
             mdb.tipo AS pgto_tipo, mdb.pix_tipo, mdb.pix_chave,
             mdb.banco, mdb.agencia, mdb.conta, mdb.conta_tipo, mdb.titular_documento,
             COALESCE(ag.percentual_agencia, 0)      AS pct_agencia,
             COALESCE(ag.percentual_plataforma, 0.20) AS pct_plataforma,
             ag.nome AS agencia_nome
      FROM modelo_pagamentos mp
      LEFT JOIN modelos m ON m.id = mp.modelo_id
      LEFT JOIN modelos_dados md ON md.modelo_id = mp.modelo_id
      LEFT JOIN modelo_dados_bancarios mdb ON mdb.modelo_id = mp.modelo_id
      LEFT JOIN agencias ag ON ag.id = m.agencia_id
      WHERE mp.id = $1
    `, [id]);

    if (!rows.length) return res.status(404).send('<h3>Pagamento não encontrado</h3>');

    const p = rows[0];

    // Busca valores BRUTOS de transacoes_agency (pago + chargeback) para o mesmo mês
    const mesDate = new Date(p.mes);
    const anoMes  = mesDate.getUTCFullYear();
    const mesMes  = mesDate.getUTCMonth() + 1;
    const brutoRes = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN tipo != 'assinatura' THEN valor_modelo ELSE 0 END), 0) AS midias_bruto,
        COALESCE(SUM(CASE WHEN tipo  = 'assinatura' THEN valor_modelo ELSE 0 END), 0) AS assinaturas_bruto
      FROM transacoes_agency
      WHERE modelo_id = $1
        AND status = 'pago'
        AND ${SQL_FORA_DO_SAQUE}
        AND (gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW()))
        AND EXTRACT(YEAR  FROM CASE WHEN created_at AT TIME ZONE 'America/Sao_Paulo' >= '2026-06-24' THEN disponivel_em AT TIME ZONE 'America/Sao_Paulo' ELSE created_at AT TIME ZONE 'America/Sao_Paulo' END) = $2
        AND EXTRACT(MONTH FROM CASE WHEN created_at AT TIME ZONE 'America/Sao_Paulo' >= '2026-06-24' THEN disponivel_em AT TIME ZONE 'America/Sao_Paulo' ELSE created_at AT TIME ZONE 'America/Sao_Paulo' END) = $3
    `, [p.modelo_id, anoMes, mesMes]);

    // Saques do mês
    const saquesRes = await db.query(`
      SELECT id, valor, COALESCE(taxa_saque, 0) AS taxa_saque, origem,
        TO_CHAR(processado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') AS data_fmt
      FROM saques
      WHERE modelo_id = $1 AND status = 'pago'
        AND ${SAQUE_MES_SQL} = $2
      ORDER BY processado_em
    `, [p.modelo_id, `${anoMes}-${String(mesMes).padStart(2, '0')}`]);
    const saquesRows   = saquesRes.rows;
    const totalSacado  = saquesRows.reduce((acc, s) => acc + Number(s.valor || 0), 0);
    const totalTaxas   = saquesRows.reduce((acc, s) => acc + Number(s.taxa_saque || 0), 0);

    const nomeCompleto = p.nome_completo || p.nome_exibicao || p.modelo_nome || `Modelo #${p.modelo_id}`;
    const cpf           = p.titular_documento || '—';
    const endereco      = p.endereco || '—';
    const local         = [p.cidade, p.estado].filter(Boolean).join(' - ') || '—';
    const dataEmissao   = new Date().toLocaleDateString('pt-BR');
    const mesRefRaw     = new Date(p.mes).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const mesRefLabel   = mesRefRaw.charAt(0).toUpperCase() + mesRefRaw.slice(1);
    const reciboNum     = String(p.id).padStart(6, '0');
    const fmtBRL = v => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const pgtoTipo = (p.pgto_tipo || '').toLowerCase() || (p.pix_chave ? 'pix' : p.banco ? 'transferencia' : null);
    let tipoPagamento = '—';
    if (pgtoTipo === 'pix') tipoPagamento = `PIX — ${(p.pix_tipo || '').toUpperCase()}: ${p.pix_chave || '—'}`;
    else if (pgtoTipo === 'transferencia') tipoPagamento = `TED — Banco: ${p.banco || '—'} | Ag: ${p.agencia || '—'} | Conta: ${p.conta || '—'}${p.conta_tipo ? ' (' + p.conta_tipo + ')' : ''}`;

    const chargebacksVal  = Number(p.chargebacks || 0);
    const bonusVal        = Number(p.bonus        || 0);

    // Valores brutos (pago + chargeback)
    const midias_bruto      = Number(brutoRes.rows[0]?.midias_bruto      || 0);
    const assinaturas_bruto = Number(brutoRes.rows[0]?.assinaturas_bruto || 0);
    const ganhosBrutos      = midias_bruto + assinaturas_bruto;
    const saldoDoMes        = ganhosBrutos + bonusVal;
    const [ganhosDispRes, pagosDispRes, comprometidosRes] = await Promise.all([
      db.query(`SELECT COALESCE(SUM(valor_modelo) FILTER (WHERE gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW())), 0) AS v FROM transacoes_agency WHERE modelo_id = $1 AND status = 'pago' AND ${SQL_FORA_DO_SAQUE}`, [p.modelo_id]),
      db.query(`SELECT ${pagosEfetivosSql('$1')} AS v`, [p.modelo_id]),
      db.query(`SELECT COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status IN ('pago','pendente')), 0) AS v FROM saques WHERE modelo_id = $1`, [p.modelo_id])
    ]);
    const valorDisponivel = Number(ganhosDispRes.rows[0].v) - Number(pagosDispRes.rows[0].v) - Number(comprometidosRes.rows[0].v);

    try { await db.query(`INSERT INTO recibos_pagamento (pagamento_id, modelo_id, numero_recibo) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [p.id, p.modelo_id, reciboNum]); } catch (_) {}

    const saquesRowsHtml = saquesRows.length > 0
      ? saquesRows.map(s => {
          const taxa = Number(s.taxa_saque || 0);
          const taxaSpan = taxa > 0
            ? ` <span style="font-size:11px;color:#c0392b">(taxa ${fmtBRL(taxa)})</span>`
            : ` <span style="font-size:11px;color:#27a745">(gratuito)</span>`;
          return `<div class="row sub"><span class="lbl">${s.data_fmt} — Saque #${s.id}${taxaSpan} <span style="font-size:11px;color:#7B2CFF">· Solicitado por: ${SAQUE_SOLICITANTE(s.origem)}</span></span><span class="val">${fmtBRL(s.valor)}</span></div>`;
        }).join('')
      : '<div class="row sub"><span class="lbl" style="color:#999">Nenhum saque neste mês</span><span class="val">—</span></div>';

    res.send(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">
<base href="${baseUrl}/">
<title>Recibo #${reciboNum} — Velvet</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',Arial,sans-serif;background:#f0f0f0;padding:20px;color:#222;font-size:13px}
.page{background:#fff;max-width:760px;margin:0 auto;padding:40px 50px;box-shadow:0 4px 20px rgba(0,0,0,.15)}
.hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #7B2CFF;padding-bottom:20px;margin-bottom:24px}
.logo img{width:130px}
.ei{text-align:right}.ei h2{color:#7B2CFF;font-size:16px;font-weight:700}.ei p{color:#555;font-size:11px;line-height:1.7;margin-top:4px}
.ts{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px}
.ts h1{font-size:22px;font-weight:700;letter-spacing:1px}
.rm table{border-collapse:collapse}.rm td{padding:3px 8px;font-size:12px}.rm td:first-child{color:#888;font-weight:600}.rm td:last-child{font-weight:700;text-align:right}
.stamp{display:inline-block;border:2px solid #7B2CFF;color:#7B2CFF;padding:2px 12px;font-size:10px;font-weight:700;letter-spacing:2px;border-radius:3px;margin-top:6px}
.cs{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:24px;background:#f9f5ff;padding:14px 18px;border-radius:8px;border-left:4px solid #7B2CFF}
.cs h4{color:#7B2CFF;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin-bottom:6px}
.cs p{font-size:12px;color:#333;line-height:1.8}.cs p strong{color:#111}
.sec{margin-bottom:20px}
.sec-title{font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#7B2CFF;margin-bottom:8px;padding-bottom:4px;border-bottom:1px solid #e0d4ff}
.row{display:flex;justify-content:space-between;align-items:center;padding:6px 0;font-size:13px;border-bottom:1px solid #f0ebff}
.row:last-child{border-bottom:none}
.row .lbl{color:#444}
.row .val{font-weight:600;text-align:right}
.row.sub .lbl{padding-left:16px;color:#666;font-size:12px}
.row.sub .val{font-size:12px;font-weight:400}
.row.cb .val{color:#c0392b}
.row.bon .val{color:#1a7f37}
.row.total-row .lbl{font-weight:700;color:#111}
.row.total-row .val{font-weight:700;color:#7B2CFF}
.row.disponivel .lbl{font-size:14px;font-weight:700;color:#111}
.row.disponivel .val{font-size:15px;font-weight:700;color:#16a34a}
.divider{border:none;border-top:2px solid #7B2CFF;margin:10px 0}
.divider-dashed{border:none;border-top:1px dashed #ddd;margin:8px 0}
.pi{background:#f0f9f0;border:1px solid #c3e6cb;border-radius:6px;padding:12px 16px;margin-bottom:20px}
.pi h4{color:#27a745;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin-bottom:6px}
.pi p{font-size:12px;color:#333;line-height:1.8}
.ft{border-top:1px solid #ddd;padding-top:12px;text-align:center;color:#888;font-size:10px;line-height:1.7}
.pbtn{display:block;margin:20px auto 0;padding:10px 32px;background:#7B2CFF;color:#fff;border:none;border-radius:6px;font-size:14px;cursor:pointer;font-weight:600}
@media print{body{background:#fff;padding:0}.page{box-shadow:none;padding:20px}.pbtn{display:none}}
</style></head><body>
<div class="page">

  <div class="hdr">
    <div class="logo"><img src="assets/velvet.png" alt="Velvet"></div>
    <div class="ei"><h2>Velvet Entertainment Ltda</h2><p>CNPJ: 66.615.892/0001-43<br>R Cel José Eusébio, 95 casa 13 — Higienópolis<br>São Paulo — SP — CEP 01.239-030<br>Tel: (11) 97752-7031</p></div>
  </div>

  <div class="ts">
    <h1>RECIBO DE PAGAMENTO</h1>
    <div class="rm">
      <table><tr><td>RECIBO Nº</td><td>#${reciboNum}</td></tr><tr><td>DATA EMISSÃO</td><td>${dataEmissao}</td></tr><tr><td>REFERÊNCIA</td><td>${mesRefLabel}</td></tr></table>
      <div class="stamp">ORIGINAL</div>
    </div>
  </div>

  <div class="cs">
    <div><h4>Beneficiário</h4><p><strong>Nome:</strong> ${nomeCompleto}<br><strong>CPF/Doc:</strong> ${cpf}<br><strong>Endereço:</strong> ${endereco}<br><strong>Cidade/UF:</strong> ${local}</p></div>
    <div><h4>Emissor</h4><p><strong>Empresa:</strong> Velvet Entertainment Ltda<br><strong>CNPJ:</strong> 66.615.892/0001-43<br><strong>Endereço:</strong> R Cel José Eusébio, 95 casa 13<br><strong>Cidade/UF:</strong> São Paulo/SP</p></div>
  </div>

  <!-- Composição do pagamento -->
  <div class="sec">
    <div class="sec-title">Composição do pagamento — ${mesRefLabel}</div>
    <div class="row sub"><span class="lbl">Mídias</span><span class="val">${fmtBRL(midias_bruto)}</span></div>
    <div class="row sub"><span class="lbl">Assinaturas</span><span class="val">${fmtBRL(assinaturas_bruto)}</span></div>
    <div class="row total-row"><span class="lbl">Ganhos Brutos</span><span class="val">${fmtBRL(ganhosBrutos)}</span></div>
    ${bonusVal > 0 ? `<div class="row bon"><span class="lbl">Bônus</span><span class="val">+ ${fmtBRL(bonusVal)}</span></div>` : ''}
    <hr class="divider">
    <div class="row total-row"><span class="lbl">Saldo do Mês</span><span class="val">${fmtBRL(saldoDoMes)}</span></div>
  </div>

  <!-- Histórico de saques -->
  <div class="sec">
    <div class="sec-title">Histórico de Saques — ${mesRefLabel}</div>
    ${saquesRowsHtml}
    ${saquesRows.length > 0 ? `<hr class="divider-dashed">
    <div class="row total-row"><span class="lbl">Total Sacado</span><span class="val" style="color:#374151">${fmtBRL(totalSacado)}</span></div>
    ${totalTaxas > 0 ? `<div class="row sub cb"><span class="lbl">Taxas de saque</span><span class="val">− ${fmtBRL(totalTaxas)}</span></div>` : ''}` : ''}
  </div>

  <!-- Valor disponível -->
  <div class="sec">
    <hr class="divider">
    <div class="row disponivel" style="padding-top:10px"><span class="lbl">Valor Disponível no ato do fechamento</span><span class="val"${valorDisponivel < 0 ? ' style="color:#dc2626"' : ''}>${valorDisponivel < 0 ? '− ' : ''}${fmtBRL(Math.abs(valorDisponivel))}</span></div>
  </div>

  <div class="pi">
    <h4>Dados do Pagamento</h4>
    <p><strong>Data de emissão:</strong> ${dataEmissao} &nbsp;|&nbsp; <strong>Forma:</strong> ${tipoPagamento}</p>
  </div>

  <div class="ft">
    <p>Este documento comprova o repasse de receitas geradas na plataforma Velvet.</p>
    <p>Velvet Entertainment Ltda — CNPJ: 66.615.892/0001-43 — R Cel José Eusébio, 95 casa 13, Higienópolis, São Paulo/SP — CEP 01.239-030</p>
  </div>
</div>
<button class="pbtn" onclick="window.print()">🖨️ Salvar / Imprimir PDF</button>
</body></html>`);
  } catch (err) {
    console.error("Erro recibo:", err);
    res.status(500).send('<h3>Erro ao gerar recibo</h3>');
  }
});

router.delete("/modelo-pagamentos/:id", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      "DELETE FROM modelo_pagamentos WHERE id=$1 RETURNING id",
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ erro: "Pagamento não encontrado" });
    res.json({ ok: true });
  } catch (err) {
    console.error("Erro excluir modelo-pagamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.put("/modelo-pagamentos/:id", authAdmin, async (req, res) => {
  try {
    const { total_midias, total_assinaturas, total_geral, status, recibo_url } = req.body;

    const { rows } = await db.query(`
      UPDATE modelo_pagamentos
      SET
        total_midias = $1,
        total_assinaturas = $2,
        total_geral = $3,
        status = $4,
        recibo_url = $5,
        pago_em = CASE
          WHEN $4 = 'pago' AND pago_em IS NULL THEN NOW()
          WHEN $4 <> 'pago' THEN NULL
          ELSE pago_em
        END
      WHERE id = $6
      RETURNING *
    `, [
      Number(total_midias || 0),
      Number(total_assinaturas || 0),
      Number(total_geral || 0),
      status,
      recibo_url || null,
      req.params.id
    ]);

    if (!rows.length) {
      return res.status(404).json({ erro: "Pagamento não encontrado" });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro atualizar modelo-pagamento:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 16. PAGAMENTOS DE AGÊNCIAS ==========

router.get("/ganhos-agencias", async (req, res) => {
  try {
    const mes = parseInt(req.query.mes) || new Date().getMonth() + 1;
    const ano = parseInt(req.query.ano) || new Date().getFullYear();
    const firstDay = `${ano}-${String(mes).padStart(2,'0')}-01`;
    const lastDay  = `${ano}-${String(mes).padStart(2,'0')}-${new Date(ano, mes, 0).getDate()}`;

    // Ganho próprio: fatia da agência (+ a parte das modelos, quando a agência as representa).
    // Parceria: percentual sobre vendas de outra agência, gravado em cada venda.
    const { rows } = await db.query(`
      WITH vendas AS (
        SELECT
          t.modelo_id,
          t.agency_fee,
          t.valor_modelo,
          COALESCE((to_jsonb(t)->>'pago_pela_agencia')::boolean, false) AS pago_pela_agencia,
          (to_jsonb(t)->>'agencia_parceira_id')::int AS parceira_id,
          ${sqlParceiraFee('t')} AS parceira_fee
        FROM transacoes_agency t
        WHERE t.status = 'pago' AND (
          (t.gateway IS DISTINCT FROM 'stripe'
            AND EXTRACT(YEAR  FROM t.created_at AT TIME ZONE 'America/Sao_Paulo') = $2
            AND EXTRACT(MONTH FROM t.created_at AT TIME ZONE 'America/Sao_Paulo') = $1)
          OR
          (t.gateway = 'stripe'
            AND t.disponivel_em IS NOT NULL AND t.disponivel_em <= NOW()
            AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') >= $3::date
            AND DATE(t.disponivel_em AT TIME ZONE 'America/Sao_Paulo') <= $4::date)
        )
      )
      SELECT
        a.id AS agencia_id,
        a.nome AS agencia_nome,
        COALESCE((to_jsonb(a)->>'representa_modelos')::boolean, false) AS representa_modelos,
        COALESCE((
          SELECT SUM(v.agency_fee + CASE
                   WHEN v.pago_pela_agencia AND COALESCE((to_jsonb(a)->>'representa_modelos')::boolean, false)
                   THEN v.valor_modelo ELSE 0 END)
          FROM vendas v
          JOIN modelos m ON m.id = v.modelo_id
          WHERE m.agencia_id = a.id
        ), 0) AS ganho_proprio,
        COALESCE((SELECT SUM(v.parceira_fee) FROM vendas v WHERE v.parceira_id = a.id), 0) AS ganho_parceria,
        COALESCE((
          SELECT SUM(p.valor)
          FROM pagamentos_agencias p
          WHERE p.agencia_id = a.id AND p.mes = $1 AND p.ano = $2
        ), 0) AS pago_mes
      FROM agencias a
    `, [mes, ano, firstDay, lastDay]);

    res.json(rows.map(r => {
      const ganho_proprio = parseFloat(r.ganho_proprio);
      const ganho_parceria = parseFloat(r.ganho_parceria);
      const ganho_mes = ganho_proprio + ganho_parceria;
      return {
        agencia_id: r.agencia_id,
        agencia_nome: r.agencia_nome,
        representa_modelos: r.representa_modelos,
        ganho_proprio,
        ganho_parceria,
        ganho_mes,
        pago_mes: parseFloat(r.pago_mes),
        saldo: ganho_mes - parseFloat(r.pago_mes),
      };
    }).sort((a, b) => b.ganho_mes - a.ganho_mes));
  } catch (err) {
    console.error("Erro ganhos-agencias:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/pagamentos-agencias", async (req, res) => {
  try {
    const mes = parseInt(req.query.mes) || new Date().getMonth() + 1;
    const ano = parseInt(req.query.ano) || new Date().getFullYear();
    const { rows } = await db.query(`
      SELECT p.*, a.nome AS agencia_nome
      FROM pagamentos_agencias p
      JOIN agencias a ON a.id = p.agencia_id
      WHERE p.mes = $1 AND p.ano = $2
      ORDER BY p.data DESC
    `, [mes, ano]);
    res.json(rows);
  } catch (err) {
    console.error("Erro pagamentos-agencias:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/pagamentos-agencias", async (req, res) => {
  try {
    const { agencia_id, valor, data, mes, ano, descricao } = req.body;
    if (!agencia_id || !valor || !data) return res.status(400).json({ erro: "agencia_id, valor e data são obrigatórios" });
    const { rows } = await db.query(`
      INSERT INTO pagamentos_agencias (agencia_id, valor, data, mes, ano, descricao)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *
    `, [agencia_id, valor, data, mes, ano, descricao || null]);
    res.json(rows[0]);
  } catch (err) {
    console.error("Erro criar pagamento-agencia:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.delete("/pagamentos-agencias/:id", async (req, res) => {
  try {
    await db.query("DELETE FROM pagamentos_agencias WHERE id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error("Erro deletar pagamento-agencia:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========== 16. AGÊNCIAS ==========

router.get("/agencias-list", async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT
        a.id,
        a.nome,
        COALESCE(a.email, '') AS email,
        COALESCE(a.percentual_agencia, 0) * 100 AS percentual_agencia,
        COALESCE(a.percentual_modelo, 0) * 100 AS percentual_modelo,
        COALESCE(a.percentual_plataforma, 0) * 100 AS percentual_plataforma,
        p.nome AS parceira_nome,
        COALESCE((to_jsonb(a)->>'percentual_parceira')::numeric, 0) * 100 AS percentual_parceira,
        a.created_at
      FROM agencias a
      LEFT JOIN agencias p ON p.id = (to_jsonb(a)->>'agencia_parceira_id')::int
      ORDER BY a.id DESC
    `);

    res.json(rows);
  } catch (err) {
    console.error("Erro /agencias-list:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/agencias/:agenciaId/modelos", async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT
        id,
        nome,
        agencia_id,
        agencia_desde
      FROM modelos
      WHERE agencia_id = $1
      ORDER BY nome
    `, [req.params.agenciaId]);

    res.json(rows);
  } catch (err) {
    console.error("Erro /agencias/:agenciaId/modelos:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.get("/agencias-impersonacoes", authAdmin, async (req, res) => {
  try {
    // Cada tabela só é criada no primeiro acesso, por isso pode ainda não existir
    const listar = sql => db.query(sql).then(r => r.rows, err => {
      if (err.code === "42P01") return [];
      throw err;
    });
    const [agencias, modelos] = await Promise.all([
      listar(`
        SELECT i.admin_id, i.admin_email, i.ip, i.created_at,
               'Agência' AS tipo, COALESCE(a.nome, '#' || i.agencia_id) AS perfil
        FROM agencia_impersonacoes i
        LEFT JOIN agencias a ON a.id = i.agencia_id
        ORDER BY i.created_at DESC
        LIMIT 200`),
      listar(`
        SELECT i.admin_id, i.admin_email, i.ip, i.created_at,
               'Modelo' AS tipo, COALESCE(m.nome_exibicao, m.nome, '#' || i.modelo_id) AS perfil
        FROM modelo_impersonacoes i
        LEFT JOIN modelos m ON m.id = i.modelo_id
        ORDER BY i.created_at DESC
        LIMIT 200`)
    ]);
    res.json([...agencias, ...modelos]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 200));
  } catch (err) {
    console.error("Erro listar impersonações:", err);
    res.status(500).json({ error: "Erro ao carregar acessos de suporte" });
  }
});

// Entrar como modelo (suporte): mesmo princípio do acesso às agências.
// O que fica bloqueado neste modo está em middleware/modoSuporte.js.
router.post("/modelos/:id/impersonar", authAdmin, async (req, res) => {
  try {
    const modeloId = Number(req.params.id);
    if (!Number.isInteger(modeloId) || modeloId <= 0) return res.status(400).json({ error: "ID inválido" });

    const { rows } = await db.query(`
      SELECT m.id, COALESCE(m.nome_exibicao, m.nome) AS nome,
             u.id AS user_id, u.email, u.ativo, u.bloqueado, u.token_version
      FROM modelos m
      JOIN users u ON u.id = m.user_id
      WHERE m.id = $1
      LIMIT 1
    `, [modeloId]);
    if (!rows.length) return res.status(404).json({ error: "Modelo sem conta de acesso" });
    const m = rows[0];
    if (!m.ativo || m.bloqueado) {
      return res.status(409).json({ error: "A conta desta modelo está desativada ou bloqueada" });
    }

    await db.query(`
      CREATE TABLE IF NOT EXISTS modelo_impersonacoes (
        id SERIAL PRIMARY KEY,
        admin_id INTEGER NOT NULL,
        admin_email TEXT,
        modelo_id INTEGER NOT NULL,
        ip TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`);
    await db.query(
      `INSERT INTO modelo_impersonacoes (admin_id, admin_email, modelo_id, ip)
       VALUES ($1, $2, $3, $4)`,
      [req.admin.id, req.admin.email, modeloId, req.ip]
    );

    const token = require("jsonwebtoken").sign(
      { id: m.user_id, email: m.email, role: "modelo", tv: m.token_version, imp_admin: req.admin.id, imp_modelo: m.id },
      process.env.JWT_SECRET,
      { expiresIn: "4h" }
    );
    res.json({ token });
  } catch (err) {
    console.error("Erro impersonar modelo:", err);
    res.status(500).json({ error: "Erro ao entrar como modelo" });
  }
});

// Entrar como agência (suporte): token curto, sem expor senha, com registo de auditoria
router.post("/agencias/:id/impersonar", authAdmin, async (req, res) => {
  try {
    const agenciaId = Number(req.params.id);
    if (!agenciaId) return res.status(400).json({ error: "ID inválido" });

    const { rows } = await db.query(
      "SELECT id, email, nome FROM agencias WHERE id = $1 LIMIT 1",
      [agenciaId]
    );
    if (!rows.length) return res.status(404).json({ error: "Agência não encontrada" });
    const ag = rows[0];

    let tv = 0;
    try {
      const r = await db.query("SELECT token_version FROM agencias WHERE id = $1", [agenciaId]);
      tv = r.rows[0]?.token_version ?? 0;
    } catch (_) { /* migration pendente */ }

    await db.query(`
      CREATE TABLE IF NOT EXISTS agencia_impersonacoes (
        id SERIAL PRIMARY KEY,
        admin_id INTEGER NOT NULL,
        admin_email TEXT,
        agencia_id INTEGER NOT NULL,
        ip TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`);
    await db.query(
      `INSERT INTO agencia_impersonacoes (admin_id, admin_email, agencia_id, ip)
       VALUES ($1, $2, $3, $4)`,
      [req.admin.id, req.admin.email, agenciaId, req.ip]
    );

    const jwt = require("jsonwebtoken");
    const token = jwt.sign(
      { id: ag.id, email: ag.email, role: "agencia", tv, imp_by: req.admin.id },
      process.env.JWT_SECRET,
      { expiresIn: "1h" }
    );

    res.json({ token, agencia: { id: ag.id, nome: ag.nome, email: ag.email } });
  } catch (err) {
    console.error("Erro impersonar agência:", err);
    res.status(500).json({ error: "Erro ao entrar como agência" });
  }
});

// A divisão de cada venda (em %) tem de somar 100, contando a agência parceira.
// Devolve a mensagem de erro, ou null se estiver tudo certo.
function validarPercentuais(agencia, modelo, velvet, parceira = 0) {
  const valores = [agencia, modelo, velvet, parceira].map(v => Number(v || 0));
  if (valores.some(v => !Number.isFinite(v) || v < 0)) return "Percentuais devem ser números válidos";
  const soma = Number(valores.reduce((s, v) => s + v, 0).toFixed(2));
  if (soma === 100) return null;
  const [ag, mod, vel, parc] = valores;
  return `A soma deve ser 100%. Modelo ${mod}% + Agência ${ag}% + Velvet ${vel}%${parc > 0 ? ` + Parceira ${parc}%` : ''} = ${soma}%`;
}

router.put("/agencias/:id", authAdmin, async (req, res) => {
  try {
    const agenciaId = Number(req.params.id);
    const { percentual_agencia, percentual_modelo, percentual_plataforma } = req.body;

    const admin_id = req.user?.id;
    const user_id = req.user?.id;

    if (!agenciaId) {
      return res.status(400).json({ erro: "Agência inválida" });
    }

    const agenciaAtual = await db.query(
      `SELECT nome, percentual_agencia, percentual_modelo, percentual_plataforma,
              COALESCE((to_jsonb(a)->>'percentual_parceira')::numeric, 0) * 100 AS pct_parceira
         FROM agencias a WHERE id = $1`,
      [agenciaId]
    );

    if (!agenciaAtual.rows.length) {
      return res.status(404).json({ erro: "Agência não encontrada" });
    }

    const { nome, percentual_agencia: percAntigo, percentual_modelo: percModeloAntigo, percentual_plataforma: percPlatAntigo } = agenciaAtual.rows[0];

    const erroPercentuais = validarPercentuais(
      percentual_agencia, percentual_modelo, percentual_plataforma, agenciaAtual.rows[0].pct_parceira
    );
    if (erroPercentuais) return res.status(400).json({ erro: erroPercentuais });

    const { rows } = await db.query(`
      UPDATE agencias
      SET
        percentual_agencia = $1,
        percentual_modelo = $2,
        percentual_plataforma = $3
      WHERE id = $4
      RETURNING id, nome, percentual_agencia, percentual_modelo, percentual_plataforma
    `, [
      percentual_agencia ? Number(percentual_agencia) / 100 : 0,
      percentual_modelo ? Number(percentual_modelo) / 100 : 0,
      percentual_plataforma ? Number(percentual_plataforma) / 100 : 0,
      agenciaId
    ]);

    const motivo = `Alteração de percentuais da agência ${nome}: Agência ${(percAntigo * 100).toFixed(0)}% → ${percentual_agencia}%, Modelo ${(percModeloAntigo * 100).toFixed(0)}% → ${percentual_modelo}%, Plataforma ${(percPlatAntigo * 100).toFixed(0)}% → ${percentual_plataforma}%`;

    await db.query(`
      INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
      VALUES ($1, $2, NOW(), $3, $4, $5)
    `, [admin_id, motivo, user_id, 'admin', 'alteracao_percentuais_agencia']);

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro ao alterar agência:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.put("/modelos/:id/agencia", authAdmin, async (req, res) => {
  try {
    const modeloId = Number(req.params.id);
    const agencia_id = req.body.agencia_id ? Number(req.body.agencia_id) : null;

    const admin_id = req.user?.id;
    const user_id = req.user?.id;

    console.log("DEBUG - modeloId:", modeloId, "agencia_id:", agencia_id, "admin_id:", admin_id);

    if (!modeloId) {
      return res.status(400).json({ erro: "Modelo inválido" });
    }

    if (!admin_id || !user_id) {
      return res.status(401).json({ erro: "Usuário não autenticado" });
    }

    if (agencia_id !== null) {
      const agenciaExiste = await db.query(
        `SELECT id FROM agencias WHERE id = $1 LIMIT 1`,
        [agencia_id]
      );

      if (!agenciaExiste.rows.length) {
        return res.status(404).json({ erro: "Agência não encontrada" });
      }
    }

    const modeloAtual = await db.query(
      `SELECT agencia_id, nome FROM modelos WHERE id = $1`,
      [modeloId]
    );

    if (!modeloAtual.rows.length) {
      return res.status(404).json({ erro: "Modelo não encontrada" });
    }

    const agenciaAnterior = modeloAtual.rows[0]?.agencia_id;
    const nomeModelo = modeloAtual.rows[0]?.nome;

    const { rows } = await db.query(`
      UPDATE modelos
      SET
        agencia_id = $1::integer,
        agencia_desde = CASE
          WHEN $1::integer IS NULL THEN NULL
          WHEN agencia_id IS DISTINCT FROM $1::integer THEN NOW()
          ELSE agencia_desde
        END,
        atualizado_em = NOW()
      WHERE id = $2
      RETURNING id, nome, agencia_id, agencia_desde
    `, [agencia_id, modeloId]);

    if (!rows.length) {
      return res.status(500).json({ erro: "Falha ao atualizar modelo" });
    }

    const motivo = `Alteração de agência da modelo ${nomeModelo}: ${agenciaAnterior || 'Sem agência'} → ${agencia_id || 'Sem agência'}`;

    try {
      await db.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, motivo, user_id, 'admin', 'alteracao_agencia_modelo']);
    } catch (logErr) {
      console.error("Erro ao registrar no log:", logErr);
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro ao alterar agência da modelo:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

router.post("/agencias", authAdmin, async (req, res) => {
  try {
    let { nome, email, senha, percentual_agencia, percentual_modelo, percentual_plataforma } = req.body;

    const admin_id = req.user?.id;
    const user_id = req.user?.id;

    // Validações
    if (!nome || nome.trim() === '') {
      return res.status(400).json({ erro: "Nome da agência é obrigatório" });
    }

    if (!senha || senha.trim() === '') {
      return res.status(400).json({ erro: "Senha é obrigatória" });
    }

    if (!admin_id || !user_id) {
      return res.status(401).json({ erro: "Usuário não autenticado" });
    }

    // Converter percentuais para números
    percentual_agencia = percentual_agencia !== undefined && percentual_agencia !== null && percentual_agencia !== '' 
      ? Number(percentual_agencia) 
      : 0;
    percentual_modelo = percentual_modelo !== undefined && percentual_modelo !== null && percentual_modelo !== '' 
      ? Number(percentual_modelo) 
      : 0;
    percentual_plataforma = percentual_plataforma !== undefined && percentual_plataforma !== null && percentual_plataforma !== '' 
      ? Number(percentual_plataforma) 
      : 0;

    if (isNaN(percentual_agencia) || isNaN(percentual_modelo) || isNaN(percentual_plataforma)) {
      return res.status(400).json({ erro: "Percentuais devem ser números válidos" });
    }

    const erroPercentuais = validarPercentuais(percentual_agencia, percentual_modelo, percentual_plataforma);
    if (erroPercentuais) return res.status(400).json({ erro: erroPercentuais });

    // Hash da senha com bcrypt
    const senhaHash = await bcrypt.hash(senha, 10);

    // Inserir nova agência
    const { rows } = await db.query(`
      INSERT INTO agencias (nome, email, senha, percentual_agencia, percentual_modelo, percentual_plataforma)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, nome, email, percentual_agencia, percentual_modelo, percentual_plataforma, created_at
    `, [
      nome.trim(),
      email && email.trim() ? email.trim() : null,
      senhaHash,
      percentual_agencia / 100,
      percentual_modelo / 100,
      percentual_plataforma / 100
    ]);

    if (!rows.length) {
      return res.status(500).json({ erro: "Falha ao criar agência" });
    }

    // Registrar no log
    const motivo = `Nova agência criada: ${nome}. Percentuais - Agência: ${percentual_agencia}%, Modelo: ${percentual_modelo}%, Plataforma: ${percentual_plataforma}%`;

    try {
      await db.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, motivo, user_id, 'admin', 'criacao_agencia']);
    } catch (logErr) {
      console.error("Erro ao registrar no log:", logErr);
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro ao criar agência:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

// ==================== 17. CHARGEBACKS ====================

router.get("/chargebacks-list", async (req, res) => {
  try {
    const m = parseMes(req.query.mes);
    const params = [];
    let where = "1=1";

    if (m) {
      where += ` AND EXTRACT(YEAR FROM cb.data) = $${params.length + 1} AND EXTRACT(MONTH FROM cb.data) = $${params.length + 2}`;
      params.push(m.ano, m.mes);
    }

    const modeloId = Number(req.query.modelo_id);
    if (modeloId) {
      where += ` AND cb.modelo_id = $${params.length + 1}`;
      params.push(modeloId);
    }

    const { rows } = await db.query(`
      SELECT
        cb.id,
        cb.plataforma,
        cb.valor,
        cb.data,
        cb.status,
        cb.motivo,
        cb.comprovante,
        cb.criado_em,
        cb.tipo,
        cb.gateway,
        cb.cliente_id,
        cb.modelo_id,
        cb.valor_modelo,
        u.email  AS cliente_email,
        COALESCE(cd.nome_completo, u.email) AS cliente_nome,
        m.nome_exibicao AS modelo_nome
      FROM chargebacks cb
      LEFT JOIN clientes c   ON c.id  = cb.cliente_id
      LEFT JOIN users u      ON u.id  = c.user_id
      LEFT JOIN clientes_dados cd ON cd.cliente_id = cb.cliente_id
      LEFT JOIN modelos m    ON m.id  = cb.modelo_id
      WHERE ${where}
      ORDER BY cb.criado_em DESC
    `, params);
    res.json(rows);
  } catch (err) {
    console.error("Erro /chargebacks-list:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/chargebacks", authAdmin, (req, res, next) => {
  uploadPublico.single('comprovante')(req, res, (err) => {
    if (err) return res.status(500).json({ erro: "Erro no upload do comprovante: " + err.message });
    next();
  });
}, async (req, res) => {
  try {
    let { plataforma, valor, data, motivo, email, modelo_id, tipo, gateway, valor_modelo } = req.body;
    const comprovante = req.file ? req.file.location : null;

    const admin_id = req.user?.id;
    const user_id  = req.user?.id;

    if (!plataforma) return res.status(400).json({ erro: "Plataforma obrigatória" });
    if (!valor || isNaN(valor) || valor <= 0) return res.status(400).json({ erro: "Valor inválido" });
    if (!data) return res.status(400).json({ erro: "Data é obrigatória" });
    if (!motivo?.trim()) return res.status(400).json({ erro: "Motivo é obrigatório" });
    if (!comprovante) return res.status(400).json({ erro: "Comprovante é obrigatório" });
    if (!admin_id) return res.status(401).json({ erro: "Usuário não autenticado" });

    valor = Number(valor);
    const valorModeloNum = (valor_modelo !== undefined && valor_modelo !== null && valor_modelo !== '') ? Number(valor_modelo) : null;

    // Resolve cliente_id a partir do email
    let cliente_id = null;
    if (email?.trim()) {
      const { rows: cRows } = await db.query(
        `SELECT c.id FROM clientes c JOIN users u ON u.id = c.user_id WHERE LOWER(u.email) = LOWER($1) LIMIT 1`,
        [email.trim()]
      );
      if (cRows.length) cliente_id = cRows[0].id;
    }

    const modeloIdNum = modelo_id ? Number(modelo_id) : null;
    const tipoFinal   = tipo    || null;
    const gatewayFinal = gateway || null;

    const { rows } = await db.query(`
      INSERT INTO chargebacks (plataforma, valor, data, motivo, comprovante, cliente_id, modelo_id, tipo, gateway, valor_modelo)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [plataforma, valor, data, motivo.trim(), comprovante, cliente_id, modeloIdNum, tipoFinal, gatewayFinal, valorModeloNum]);

    if (!rows.length) return res.status(500).json({ erro: "Falha ao registrar chargeback" });

    // Marca transacao_agency como chargeback (se cliente e modelo forem conhecidos)
    if (cliente_id && modeloIdNum && tipoFinal) {
      await db.query(`
        UPDATE transacoes_agency
        SET status = 'chargeback', chargeback_motivo = $4
        WHERE id = (
          SELECT id FROM transacoes_agency
          WHERE cliente_id = $1 AND modelo_id = $2 AND tipo = $3 AND status = 'pago'
          ORDER BY created_at DESC
          LIMIT 1
        )
      `, [cliente_id, modeloIdNum, tipoFinal, motivo.trim()]);
    }

    try {
      await db.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, `Chargeback: ${plataforma} R$ ${valor.toFixed(2)} — ${motivo}`, user_id, 'admin', 'chargeback_novo']);
    } catch (_) {}

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro ao criar chargeback:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

router.delete("/chargebacks/:id", authAdmin, async (req, res) => {
  try {
    const chargebackId = Number(req.params.id);

    const admin_id = req.user?.id;
    const user_id = req.user?.id;

    if (!chargebackId) {
      return res.status(400).json({ erro: "Chargeback inválido" });
    }

    if (!admin_id || !user_id) {
      return res.status(401).json({ erro: "Usuário não autenticado" });
    }

    const chargeback = await db.query(
      `SELECT plataforma, valor FROM chargebacks WHERE id = $1`,
      [chargebackId]
    );

    if (!chargeback.rows.length) {
      return res.status(404).json({ erro: "Chargeback não encontrado" });
    }

    await db.query(`DELETE FROM chargebacks WHERE id = $1`, [chargebackId]);

    // Registrar no log
    const motevoLog = `Chargeback deletado: ${chargeback.rows[0].plataforma} - R$ ${chargeback.rows[0].valor.toFixed(2)}`;

    try {
      await db.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, motevoLog, user_id, 'admin', 'chargeback_deletado']);
    } catch (logErr) {
      console.error("Erro ao registrar no log:", logErr);
    }

    res.json({ success: true });
  } catch (err) {
    console.error("Erro ao deletar chargeback:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

router.patch("/chargebacks/:id", authAdmin, async (req, res) => {
  try {
    const chargebackId = Number(req.params.id);
    if (!chargebackId) return res.status(400).json({ erro: "ID inválido" });

    let { plataforma, valor, data, motivo, email, modelo_id, tipo, gateway, valor_modelo } = req.body;
    if (!plataforma) return res.status(400).json({ erro: "Plataforma obrigatória" });
    if (!valor || isNaN(valor)) return res.status(400).json({ erro: "Valor inválido" });
    if (!data) return res.status(400).json({ erro: "Data obrigatória" });

    valor = Number(valor);
    const modeloIdNum = modelo_id ? Number(modelo_id) : null;
    const valorModeloNum = (valor_modelo !== undefined && valor_modelo !== null && valor_modelo !== '') ? Number(valor_modelo) : null;

    let cliente_id = null;
    if (email?.trim()) {
      const { rows: cRows } = await db.query(
        `SELECT c.id FROM clientes c JOIN users u ON u.id = c.user_id WHERE LOWER(u.email) = LOWER($1) LIMIT 1`,
        [email.trim()]
      );
      if (cRows.length) cliente_id = cRows[0].id;
    }

    const { rows } = await db.query(`
      UPDATE chargebacks
      SET plataforma = $1, valor = $2, data = $3, motivo = $4,
          cliente_id   = COALESCE($5, cliente_id),
          modelo_id    = COALESCE($6, modelo_id),
          tipo         = COALESCE($7, tipo),
          gateway      = COALESCE($8, gateway),
          valor_modelo = $9
      WHERE id = $10
      RETURNING *
    `, [plataforma, valor, data, motivo?.trim() || null, cliente_id, modeloIdNum, tipo || null, gateway || null, valorModeloNum, chargebackId]);

    if (!rows.length) return res.status(404).json({ erro: "Chargeback não encontrado" });

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro ao editar chargeback:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

router.get("/chargebacks/:id/comprovante", authAdmin, async (req, res) => {
  try {
    const chargebackId = Number(req.params.id);
    const { rows } = await db.query(`SELECT comprovante FROM chargebacks WHERE id = $1`, [chargebackId]);
    if (!rows.length || !rows[0].comprovante) return res.status(404).json({ erro: "Comprovante não encontrado" });

    const fileUrl = rows[0].comprovante;
    const urlObj = new URL(fileUrl);
    // path-style: /<bucket>/key  → remove leading /<bucket>/
    const key = urlObj.pathname.replace(/^\/[^/]+\//, '');

    const signedUrl = s3Privado.getSignedUrl('getObject', {
      Bucket: process.env.R2_BUCKET,
      Key: key,
      Expires: 300
    });

    res.json({ url: signedUrl });
  } catch (err) {
    console.error("Erro ao gerar signed URL:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

 
// ==================== 19. DESPESAS ====================
 
router.get("/despesas-list", async (req, res) => {
  try {
    const mes = parseInt(req.query.mes) || new Date().getMonth() + 1;
    const ano = parseInt(req.query.ano) || new Date().getFullYear();
    const { rows } = await db.query(`
      SELECT id, categoria, descricao, valor, data, comprovante, criado_em
      FROM despesas
      WHERE EXTRACT(MONTH FROM data) = $1 AND EXTRACT(YEAR FROM data) = $2
      ORDER BY data DESC
    `, [mes, ano]);

    res.json(rows);
  } catch (err) {
    console.error("Erro /despesas-list:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});
 
router.post("/despesas", authAdmin, uploadPublico.single('comprovante'), async (req, res) => {
  try {
    let { categoria, descricao, valor, data } = req.body;
    const comprovante = req.file ? req.file.location : null;
 
    const admin_id = req.user?.id;
    const user_id = req.user?.id;
 
    // Validações
    const categoriasValidas = ['banco_dados', 'render', 'cloudflare', 'hostinger', 'claude', 'email', 'salario', 'endereco', 'contabilidade', 'taxas_cnpj', 'agua', 'luz', 'telefone', 'gas', 'outro'];
    
    if (!categoria || !categoriasValidas.includes(categoria)) {
      return res.status(400).json({ erro: "Categoria inválida" });
    }
 
    if (!descricao || descricao.trim() === '') {
      return res.status(400).json({ erro: "Descrição é obrigatória" });
    }
 
    if (!valor || isNaN(valor) || valor <= 0) {
      return res.status(400).json({ erro: "Valor inválido" });
    }
 
    if (!data) {
      return res.status(400).json({ erro: "Data é obrigatória" });
    }
 
    if (!comprovante) {
      return res.status(400).json({ erro: "Comprovante é obrigatório" });
    }
 
    if (!admin_id || !user_id) {
      return res.status(401).json({ erro: "Usuário não autenticado" });
    }
 
    valor = Number(valor);
    descricao = descricao.trim();
 
    const { rows } = await db.query(`
      INSERT INTO despesas (categoria, descricao, valor, data, comprovante)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, categoria, descricao, valor, data, comprovante, criado_em
    `, [categoria, descricao, valor, data, comprovante]);
 
    if (!rows.length) {
      return res.status(500).json({ erro: "Falha ao registrar despesa" });
    }
 
    // Registrar no log
    const motevoLog = `Despesa registrada: ${categoria} - ${descricao} - $ ${valor.toFixed(2)}`;
 
    try {
      await db.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, motevoLog, user_id, 'admin', 'despesa_nova']);
    } catch (logErr) {
      console.error("Erro ao registrar no log:", logErr);
    }
 
    res.json(rows[0]);
  } catch (err) {
    console.error("Erro ao criar despesa:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});
 
router.delete("/despesas/:id", authAdmin, async (req, res) => {
  try {
    const despesaId = Number(req.params.id);
 
    const admin_id = req.user?.id;
    const user_id = req.user?.id;
 
    if (!despesaId) {
      return res.status(400).json({ erro: "Despesa inválida" });
    }
 
    if (!admin_id || !user_id) {
      return res.status(401).json({ erro: "Usuário não autenticado" });
    }
 
    const despesa = await db.query(
      `SELECT categoria, descricao, valor FROM despesas WHERE id = $1`,
      [despesaId]
    );
 
    if (!despesa.rows.length) {
      return res.status(404).json({ erro: "Despesa não encontrada" });
    }
 
    await db.query(`DELETE FROM despesas WHERE id = $1`, [despesaId]);
 
    // Registrar no log
    const motevoLog = `Despesa deletada: ${despesa.rows[0].categoria} - ${despesa.rows[0].descricao} - R$ ${despesa.rows[0].valor.toFixed(2)}`;
 
    try {
      await db.query(`
        INSERT INTO admin_seguranca_historico (admin_id, motivo, data, user_id, tipo_user, acao)
        VALUES ($1, $2, NOW(), $3, $4, $5)
      `, [admin_id, motevoLog, user_id, 'admin', 'despesa_deletada']);
    } catch (logErr) {
      console.error("Erro ao registrar no log:", logErr);
    }
 
    res.json({ success: true });
  } catch (err) {
    console.error("Erro ao deletar despesa:", err.message);
    res.status(500).json({ erro: "Erro interno: " + err.message });
  }
});

// ========================================
// NEWSLETTER
// ========================================

const { Resend } = require("resend");
const _resendNewsletter = new Resend(process.env.RESEND_API_KEY);

router.get("/newsletter/resumo", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT COUNT(*) AS total
      FROM modelos m
      JOIN users u ON u.id = m.user_id
      WHERE m.verificada = true AND m.ativo = true AND u.email IS NOT NULL
    `);
    res.json({ total: Number(rows[0].total) });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

router.get("/newsletter/clientes/resumo", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT COUNT(*) AS total
      FROM clientes c
      JOIN users u ON u.id = c.user_id
      WHERE c.ativo = true
        AND (c.bloqueado IS NULL OR c.bloqueado = false)
        AND c.desativado_em IS NULL
        AND u.email IS NOT NULL AND TRIM(u.email) != ''
    `);
    res.json({ total: Number(rows[0].total) });
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

router.get("/newsletter/modelos", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT m.id, COALESCE(m.nome_exibicao, m.nome, u.email) AS nome, u.email
      FROM modelos m
      JOIN users u ON u.id = m.user_id
      WHERE m.verificada = true AND m.ativo = true AND u.email IS NOT NULL
      ORDER BY nome ASC
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

router.get("/newsletter/historico", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT id, assunto, total_enviados, erro, criado_em
      FROM newsletter_envios
      ORDER BY criado_em DESC
      LIMIT 20
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ erro: err.message });
  }
});

router.post("/newsletter/enviar", authAdmin, async (req, res) => {
  const { assunto, mensagem, tipo = "modelos", modelo_ids, emails_extras } = req.body;
  if (!assunto || !mensagem) {
    return res.status(400).json({ erro: "Assunto e mensagem são obrigatórios." });
  }
  if (!["modelos", "clientes"].includes(tipo)) {
    return res.status(400).json({ erro: "Tipo inválido." });
  }

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  try {
    let rows = [];

    if (tipo === "clientes") {
      const result = await db.query(`
        SELECT u.email
        FROM clientes c
        JOIN users u ON u.id = c.user_id
        WHERE c.ativo = true
          AND (c.bloqueado IS NULL OR c.bloqueado = false)
          AND c.desativado_em IS NULL
          AND u.email IS NOT NULL
          AND TRIM(u.email) != ''
      `);
      rows = result.rows;
    } else {
      if (Array.isArray(modelo_ids) && modelo_ids.length > 0) {
        const result = await db.query(`
          SELECT u.email
          FROM modelos m
          JOIN users u ON u.id = m.user_id
          WHERE m.id = ANY($1)
            AND u.email IS NOT NULL
            AND TRIM(u.email) != ''
        `, [modelo_ids]);
        rows = result.rows;
      } else {
        const result = await db.query(`
          SELECT u.email
          FROM modelos m
          JOIN users u ON u.id = m.user_id
          WHERE m.verificada = true AND m.ativo = true
            AND u.email IS NOT NULL
            AND TRIM(u.email) != ''
        `);
        rows = result.rows;
      }
    }

    // Merge emails da lista + extras (deduplicados)
    const extrasValidados = Array.isArray(emails_extras)
      ? emails_extras.map(e => e.trim().toLowerCase()).filter(e => EMAIL_REGEX.test(e))
      : [];

    const emailsLista = rows.map(r => r.email.trim().toLowerCase()).filter(e => EMAIL_REGEX.test(e));
    const emails = [...new Set([...emailsLista, ...extrasValidados])];

    if (emails.length === 0) {
      return res.status(400).json({ erro: "Nenhum email válido encontrado para envio." });
    }

    const html = `
      <div style="font-family: Arial, Helvetica, sans-serif; background:#f6f3fb; padding:24px; color:#2d1f3d;">
        <div style="max-width:600px; margin:0 auto; background:#ffffff; padding:32px; border-radius:12px;">
          <h2 style="margin-top:0; margin-bottom:20px; color:#6f42c1; text-align:center;">
            ${assunto}
          </h2>
          <div style="line-height:1.7; font-size:15px;">
            ${mensagem}
          </div>
          <div style="text-align:center; margin:32px 0 8px;">
            <a href="https://www.velvet.lat"
               style="display:inline-block; background:#6f42c1; color:#ffffff; text-decoration:none; padding:14px 28px; border-radius:10px; font-weight:bold; font-size:15px;">
              Acessar a plataforma
            </a>
          </div>
          <p style="margin:24px 0 0; text-align:center; color:#6b5a7d;">
            Equipe Velvet 💜
          </p>
        </div>
      </div>
    `;

    // Envia em lotes de 100 via Resend Batch API
    const LOTE = 100;
    let enviados = 0;
    for (let i = 0; i < emails.length; i += LOTE) {
      const lote = emails.slice(i, i + LOTE);
      await _resendNewsletter.batch.send(
        lote.map(email => ({
          from: "Velvet <contato@velvet.lat>",
          to: email,
          subject: assunto,
          html
        }))
      );
      enviados += lote.length;
    }

    await db.query(
      `INSERT INTO newsletter_envios (assunto, mensagem, total_enviados, tipo, admin_id) VALUES ($1, $2, $3, $4, $5)`,
      [assunto, mensagem, enviados, tipo, req.user.id]
    );

    res.json({ ok: true, total: enviados, extras: extrasValidados.length });
  } catch (err) {
    console.error("Erro newsletter:", err);
    await db.query(
      `INSERT INTO newsletter_envios (assunto, mensagem, total_enviados, erro, tipo, admin_id) VALUES ($1, $2, 0, $3, $4, $5)`,
      [assunto, mensagem, err.message, tipo, req.user?.id]
    ).catch(() => {});
    res.status(500).json({ erro: "Erro ao enviar newsletter." });
  }
});

// ==================== 20. NOTIFICAÇÕES ADMIN (SINO) ====================

router.get("/notificacoes", auth, authAdmin, async (req, res) => {
  try {
    const apenasNaoLidas = req.query.apenas_nao_lidas === "true";
    const limit = Math.min(Number(req.query.limit) || 30, 100);

    const where = apenasNaoLidas ? "WHERE lida = false" : "";

    const { rows } = await db.query(
      `SELECT * FROM admin_notificacoes ${where} ORDER BY criado_em DESC LIMIT $1`,
      [limit]
    );

    const totalNaoLidasQ = await db.query(
      `SELECT COUNT(*)::int AS total FROM admin_notificacoes WHERE lida = false`
    );

    res.json({
      rows,
      total_nao_lidas: totalNaoLidasQ.rows[0]?.total || 0
    });
  } catch (err) {
    console.error("Erro /notificacoes:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/notificacoes/:id/lida", auth, authAdmin, async (req, res) => {
  try {
    await db.query(
      `UPDATE admin_notificacoes SET lida = true WHERE id = $1`,
      [Number(req.params.id)]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("Erro marcar notificação lida:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.post("/notificacoes/marcar-todas-lidas", auth, authAdmin, async (req, res) => {
  try {
    await db.query(`UPDATE admin_notificacoes SET lida = true WHERE lida = false`);
    res.json({ ok: true });
  } catch (err) {
    console.error("Erro marcar todas notificações lidas:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========================================
// OCORRÊNCIAS — ADMIN
// ========================================

router.get("/ocorrencias", authAdmin, async (req, res) => {
  try {
    const { status, search, page: pageQ, limit: limitQ } = req.query;
    const pageNum = Math.max(1, Number(pageQ) || 1);
    const perPage = Math.min(100, Number(limitQ) || 30);
    const offset  = (pageNum - 1) * perPage;

    const params = [];
    const conditions = [];

    if (status && status !== "todas") {
      params.push(status);
      conditions.push(`o.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(o.email ILIKE $${params.length} OR o.nome_completo ILIKE $${params.length} OR o.modelo_nome ILIKE $${params.length})`);
    }

    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";

    const countRes = await db.query(
      `SELECT COUNT(*) FROM logs_ocorrencias o ${where}`,
      params
    );
    const total = Number(countRes.rows[0].count);

    params.push(perPage, offset);
    const { rows } = await db.query(
      `SELECT o.id, o.cliente_id, o.tipo, o.subtipo, o.nome_completo, o.email,
              o.modelo_nome, o.descricao, o.status, o.resposta, o.resposta_at,
              o.resposta_admin, o.anexo_filename, o.anexo_resposta_filename,
              o.criado_em AS created_at,
              u.email AS cliente_email
         FROM logs_ocorrencias o
         LEFT JOIN clientes c ON c.id = o.cliente_id
         LEFT JOIN users u ON u.id = c.user_id
         ${where}
         ORDER BY o.criado_em DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    // Busca histórico de respostas para cada ocorrência retornada
    for (const row of rows) row.historico = [];
    if (rows.length) {
      const ids = rows.map(r => r.id);
      try {
        const { rows: hist } = await db.query(
          `SELECT id, ocorrencia_id, resposta, resposta_admin, status_salvo, anexo_filename, criado_em
             FROM logs_ocorrencias_rascunhos
            WHERE ocorrencia_id = ANY($1)
            ORDER BY criado_em ASC`,
          [ids]
        );
        const byId = {};
        for (const r of hist) {
          if (!byId[r.ocorrencia_id]) byId[r.ocorrencia_id] = [];
          byId[r.ocorrencia_id].push(r);
        }
        for (const row of rows) row.historico = byId[row.id] || [];
      } catch (histErr) {
        console.error("Busca histórico ocorrências falhou (rode create_ocorrencias_rascunhos.sql):", histErr.message);
      }
    }

    // Garante retrocompatibilidade: se não há histórico mas há resposta no campo principal, expõe como item
    for (const row of rows) {
      if (!row.historico.length && row.resposta) {
        row.historico = [{
          id: null,
          ocorrencia_id: row.id,
          resposta: row.resposta,
          resposta_admin: row.resposta_admin,
          status_salvo: row.status === 'fechada' ? 'fechada' : 'pendente',
          anexo_filename: row.anexo_resposta_filename,
          criado_em: row.resposta_at
        }];
      }
      row.rascunhos = row.historico; // mantém compatibilidade com campo antigo
    }

    res.json({ total, page: pageNum, per_page: perPage, rows });
  } catch (err) {
    console.error("Erro GET /admin/dashboard/ocorrencias:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.patch("/ocorrencias/:id", authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, resposta, anexo_resposta_base64, anexo_resposta_filename } = req.body;

    const adminEmail = req.admin?.email || req.user?.email || "admin";

    const fields = [];
    const params = [];

    if (status) {
      params.push(status);
      fields.push(`status = $${params.length}`);
    }
    if (resposta !== undefined) {
      params.push(resposta || null);
      fields.push(`resposta = $${params.length}`);
      params.push(new Date());
      fields.push(`resposta_at = $${params.length}`);
      params.push(adminEmail);
      fields.push(`resposta_admin = $${params.length}`);
    }
    if (anexo_resposta_base64 !== undefined) {
      params.push(anexo_resposta_base64 || null);
      fields.push(`anexo_resposta_base64 = $${params.length}`);
      params.push(anexo_resposta_filename || null);
      fields.push(`anexo_resposta_filename = $${params.length}`);
    }

    if (!fields.length) return res.status(400).json({ erro: "Nada para atualizar" });

    params.push(id);
    const { rows } = await db.query(
      `UPDATE logs_ocorrencias SET ${fields.join(", ")} WHERE id = $${params.length} RETURNING *`,
      params
    );
    if (!rows.length) return res.status(404).json({ erro: "Ocorrência não encontrada" });

    // Registra entrada no histórico sempre que houver texto de resposta
    if (resposta !== undefined) {
      try {
        await db.query(
          `INSERT INTO logs_ocorrencias_rascunhos
             (ocorrencia_id, resposta, resposta_admin, status_salvo, anexo_base64, anexo_filename)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            id,
            resposta || null,
            adminEmail,
            status || 'pendente',
            anexo_resposta_base64 || null,
            anexo_resposta_filename || null,
          ]
        );
      } catch (histErr) {
        console.error("Falha ao salvar histórico (rode migration create_ocorrencias_rascunhos.sql):", histErr.message);
      }
    }

    res.json(rows[0]);
  } catch (err) {
    console.error("Erro PATCH /admin/dashboard/ocorrencias/:id:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// ========================================
// RESTRIÇÕES CLIENTE ↔ MODELO
// ========================================

// Buscar cliente para autocomplete (por email ou id)
router.get("/restricoes-cliente/busca-cliente", authAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.json([]);

    const { rows } = await db.query(`
      SELECT c.id AS cliente_id, u.email, cd.nome_completo, cd.username
      FROM clientes c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN clientes_dados cd ON cd.cliente_id = c.id
      WHERE u.email ILIKE $1
         OR c.id::text = $2
         OR cd.username ILIKE $1
      ORDER BY c.id DESC
      LIMIT 10
    `, [`%${q}%`, q]);

    res.json(rows);
  } catch (err) {
    console.error("Erro busca-cliente restricoes:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Buscar modelo para autocomplete (por nome ou id)
router.get("/restricoes-cliente/busca-modelo", authAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.json([]);

    const { rows } = await db.query(`
      SELECT m.id AS modelo_id, m.nome_exibicao, m.avatar
      FROM modelos m
      WHERE m.nome_exibicao ILIKE $1
         OR m.id::text = $2
         OR m.nome ILIKE $1
      ORDER BY m.id DESC
      LIMIT 10
    `, [`%${q}%`, q]);

    res.json(rows);
  } catch (err) {
    console.error("Erro busca-modelo restricoes:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Listar todas as restrições
router.get("/restricoes-cliente", authAdmin, async (req, res) => {
  try {
    const { limit, offset, page } = paginate(req.query, 1, 20);
    const q = String(req.query.q || "").trim();

    const where = q
      ? `WHERE (u.email ILIKE $3 OR m.nome_exibicao ILIKE $3 OR ag.nome ILIKE $3 OR c.id::text = $4 OR m.id::text = $4)`
      : "";

    const params = q ? [limit, offset, `%${q}%`, q] : [limit, offset];

    const countQ = await db.query(
      `SELECT COUNT(*)
       FROM cliente_modelo_restricoes r
       JOIN clientes c ON c.id = r.cliente_id
       JOIN modelos  m ON m.id = r.modelo_id
       JOIN users    u ON u.id = c.user_id
       LEFT JOIN agencias ag ON ag.id = NULLIF(to_jsonb(r)->>'criado_por_agencia_id', '')::int
       ${where}`,
      q ? [`%${q}%`, q] : []
    );

    const { rows } = await db.query(`
      SELECT
        r.id,
        r.cliente_id,
        u.email AS cliente_email,
        cd.nome_completo AS cliente_nome,
        r.modelo_id,
        m.nome_exibicao AS modelo_nome,
        r.motivo,
        r.criado_em,
        ag.nome AS agencia_nome
      FROM cliente_modelo_restricoes r
      JOIN clientes c   ON c.id = r.cliente_id
      JOIN users    u   ON u.id = c.user_id
      JOIN modelos  m   ON m.id = r.modelo_id
      LEFT JOIN agencias ag ON ag.id = NULLIF(to_jsonb(r)->>'criado_por_agencia_id', '')::int
      LEFT JOIN clientes_dados cd ON cd.cliente_id = c.id
      ${where}
      ORDER BY r.criado_em DESC
      LIMIT $1 OFFSET $2
    `, params);

    res.json({
      rows,
      totalPages: Math.ceil(Number(countQ.rows[0].count) / limit),
      page
    });
  } catch (err) {
    console.error("Erro listar restricoes:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

// Criar restrição
router.post("/restricoes-cliente", authAdmin, async (req, res) => {
  try {
    const { cliente_id, modelo_id, motivo } = req.body;

    if (!cliente_id || !modelo_id) {
      return res.status(400).json({ erro: "cliente_id e modelo_id são obrigatórios" });
    }

    // Verifica existência
    const [cRes, mRes] = await Promise.all([
      db.query("SELECT id FROM clientes WHERE id = $1", [cliente_id]),
      db.query("SELECT id FROM modelos  WHERE id = $1", [modelo_id])
    ]);

    if (!cRes.rows.length) return res.status(404).json({ erro: "Cliente não encontrado" });
    if (!mRes.rows.length) return res.status(404).json({ erro: "Modelo não encontrada" });

    const adminId = req.user.id || null;

    const { rows } = await db.query(`
      INSERT INTO cliente_modelo_restricoes (cliente_id, modelo_id, motivo, criado_por)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (cliente_id, modelo_id) DO NOTHING
      RETURNING id
    `, [cliente_id, modelo_id, motivo || null, adminId]);

    if (!rows.length) {
      return res.status(409).json({ erro: "Restrição já existe para este par" });
    }

    res.json({ ok: true, id: rows[0].id });
  } catch (err) {
    console.error("Erro criar restrição:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

// Remover restrição
router.delete("/restricoes-cliente/:id", authAdmin, async (req, res) => {
  try {
    const { rowCount } = await db.query(
      "DELETE FROM cliente_modelo_restricoes WHERE id = $1",
      [req.params.id]
    );

    if (!rowCount) return res.status(404).json({ erro: "Restrição não encontrada" });

    res.json({ ok: true });
  } catch (err) {
    console.error("Erro remover restrição:", err);
    res.status(500).json({ erro: "Erro interno", details: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// SAQUES — solicitações de saque das modelos
// ══════════════════════════════════════════════════════════════════════════════

function gerarReciboSaquePDF(s) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fmtBRL = v => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const W = 495;
    const saqueNum  = String(s.id).padStart(6, '0');
    const dataEmissao  = new Date().toLocaleDateString('pt-BR');
    const dataProcessado = s.processado_em
      ? new Date(s.processado_em).toLocaleDateString('pt-BR')
      : dataEmissao;
    const nomeCompleto = s.nome_completo || s.nome_exibicao || s.modelo_nome || `Modelo #${s.modelo_id}`;
    const cpf = s.titular_documento || '—';

    let tipoPagamento = '—';
    if ((s.pgto_tipo || '').toLowerCase() === 'pix' || s.chave_pix) {
      tipoPagamento = `PIX — ${(s.pix_tipo || '').toUpperCase()}: ${s.chave_pix || '—'}`;
    } else if (s.banco) {
      tipoPagamento = `TED — Banco: ${s.banco} | Ag: ${s.agencia || '—'} | Conta: ${s.conta || '—'}`;
    }

    // Cabeçalho roxo
    doc.rect(50, 50, W, 55).fill('#7B2CFF');
    doc.fillColor('white').fontSize(16).font('Helvetica-Bold').text('VELVET ENTERTAINMENT LTDA', 65, 62);
    doc.fontSize(9).font('Helvetica').text('CNPJ: 66.615.892/0001-43  •  contato@velvet.lat', 65, 82);
    doc.fillColor('black');

    // Título
    doc.moveDown(3.5);
    doc.fontSize(18).font('Helvetica-Bold').text('COMPROVANTE DE SAQUE', 50, 125, { width: W, align: 'center' });
    doc.fontSize(10).font('Helvetica').fillColor('#555')
      .text(`Nº ${saqueNum}  •  Emitido em ${dataEmissao}`, 50, 148, { width: W, align: 'center' });
    doc.fillColor('black');

    doc.moveTo(50, 168).lineTo(545, 168).strokeColor('#7B2CFF').lineWidth(1.5).stroke();

    // Dados beneficiário
    doc.rect(50, 178, W, 80).fill('#f9f5ff').stroke('#e0d4ff');
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#7B2CFF').text('BENEFICIÁRIO', 65, 188);
    doc.fillColor('#222').fontSize(10).font('Helvetica-Bold').text(nomeCompleto, 65, 200);
    doc.fontSize(9).font('Helvetica')
      .text(`CPF/Doc: ${cpf}`, 65, 215)
      .text(`ID Modelo: #${s.modelo_id}`, 65, 228);

    // Emissor lado direito
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#7B2CFF').text('EMISSOR', 320, 188);
    doc.fillColor('#222').fontSize(9).font('Helvetica')
      .text('Velvet Entertainment Ltda', 320, 200)
      .text('CNPJ: 66.615.892/0001-43', 320, 213)
      .text('R Cel José Eusébio, 95 casa 13', 320, 226)
      .text('Higienópolis — São Paulo/SP', 320, 239);
    doc.fillColor('black');

    // Box valor
    const bY = 275;
    doc.rect(50, bY, W, 70).fill('#f9f5ff').stroke('#e0d4ff');
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#7B2CFF').text('DETALHES DO SAQUE', 65, bY + 8);
    doc.fillColor('#222').fontSize(9).font('Helvetica')
      .text('Valor solicitado:', 65, bY + 24)
      .text(fmtBRL(s.valor), 230, bY + 24);
    if (s.saldo_disponivel_no_dia != null) {
      doc.text('Saldo disponível no dia:', 65, bY + 40)
         .text(fmtBRL(s.saldo_disponivel_no_dia), 230, bY + 40);
    }

    // Valor líquido em destaque
    doc.moveTo(50, bY + 56).lineTo(545, bY + 56).strokeColor('#7B2CFF').lineWidth(0.8).stroke();
    doc.fontSize(12).font('Helvetica-Bold').fillColor('#7B2CFF')
      .text('VALOR TRANSFERIDO:', 65, bY + 62)
      .text(fmtBRL(s.valor), 350, bY + 62, { width: 180, align: 'right' });
    doc.fillColor('black');

    // Dados do pagamento
    const pY = bY + 90;
    doc.rect(50, pY, W, 50).fill('#f0fff4').stroke('#c3e6cb');
    doc.fontSize(8).font('Helvetica-Bold').fillColor('#27a745').text('DADOS DA TRANSFERÊNCIA', 65, pY + 7);
    doc.fillColor('#222').fontSize(9).font('Helvetica')
      .text(`Data: ${dataProcessado}`, 65, pY + 21)
      .text(`Forma: ${tipoPagamento}`, 65, pY + 35);
    doc.fillColor('black');

    // Rodapé
    const fY = pY + 70;
    doc.moveTo(50, fY).lineTo(545, fY).strokeColor('#ddd').lineWidth(0.5).stroke();
    doc.fontSize(8).fillColor('#888').font('Helvetica')
      .text('Este documento comprova a transferência de fundos solicitada pela modelo na plataforma Velvet.', 50, fY + 8, { width: W, align: 'center' })
      .text('Velvet Entertainment Ltda — CNPJ: 66.615.892/0001-43 — São Paulo/SP', 50, fY + 20, { width: W, align: 'center' })
      .text(`Documento gerado automaticamente em ${dataEmissao}`, 50, fY + 32, { width: W, align: 'center' });

    doc.end();
  });
}

// Listar saques
router.get("/saques", authAdmin, async (req, res) => {
  try {
    const { status, modelo_id, limit = 50, offset = 0 } = req.query;
    const conds = [];
    const params = [];

    if (status) { params.push(status); conds.push(`s.status = $${params.length}`); }
    if (modelo_id) { params.push(Number(modelo_id)); conds.push(`s.modelo_id = $${params.length}`); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    params.push(Number(limit), Number(offset));

    const { rows } = await db.query(`
      SELECT
        s.*,
        m.nome AS modelo_nome, m.nome_exibicao,
        u.email AS modelo_email,
        TO_CHAR(s.solicitado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS solicitado_fmt,
        TO_CHAR(s.processado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS processado_fmt
      FROM saques s
      LEFT JOIN modelos m ON m.id = s.modelo_id
      LEFT JOIN users   u ON u.id = m.user_id
      ${where}
      ORDER BY s.solicitado_em DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    const countRes = await db.query(
      `SELECT COUNT(*) AS total FROM saques s ${where}`,
      params.slice(0, params.length - 2)
    );

    for (const row of rows) {
      row.comprovante_signed_url = row.comprovante_url
        ? s3Privado.getSignedUrl('getObject', { Bucket: process.env.R2_BUCKET_PRIVATE, Key: row.comprovante_url, Expires: 300 })
        : null;
      row.recibo_pdf_signed_url = row.recibo_pdf_url
        ? s3Privado.getSignedUrl('getObject', { Bucket: process.env.R2_BUCKET_PRIVATE, Key: row.recibo_pdf_url, Expires: 300 })
        : null;
    }

    res.json({ rows, total: Number(countRes.rows[0].total) });
  } catch (err) {
    console.error("Erro listar saques:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Detalhe saque
router.get("/saques/:id", authAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT s.*,
        m.nome AS modelo_nome, m.nome_exibicao,
        u.email AS modelo_email,
        md.nome_completo, md.endereco, md.cidade, md.estado,
        TO_CHAR(s.solicitado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS solicitado_fmt,
        TO_CHAR(s.processado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS processado_fmt
      FROM saques s
      LEFT JOIN modelos m ON m.id = s.modelo_id
      LEFT JOIN users   u ON u.id = m.user_id
      LEFT JOIN modelos_dados md ON md.modelo_id = s.modelo_id
      WHERE s.id = $1
    `, [req.params.id]);

    if (!rows.length) return res.status(404).json({ erro: 'Saque não encontrado' });
    const row = rows[0];
    row.comprovante_signed_url = row.comprovante_url
      ? s3Privado.getSignedUrl('getObject', { Bucket: process.env.R2_BUCKET_PRIVATE, Key: row.comprovante_url, Expires: 300 })
      : null;
    row.recibo_pdf_signed_url = row.recibo_pdf_url
      ? s3Privado.getSignedUrl('getObject', { Bucket: process.env.R2_BUCKET_PRIVATE, Key: row.recibo_pdf_url, Expires: 300 })
      : null;
    res.json(row);
  } catch (err) {
    console.error("Erro detalhe saque:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Saldo em tempo real de uma modelo (admin)
router.get("/saldo-modelo/:id", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.params.id);
    const [ganhosRes, pagosRes, saquesRes] = await Promise.all([
      db.query(`
        SELECT
          COALESCE(SUM(valor_modelo), 0) AS ganhos_geral,
          COALESCE(SUM(valor_modelo) FILTER (
            WHERE ${SQL_FORA_DO_SAQUE}
              AND (gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW()))
          ), 0) AS ganhos_liberados,
          COALESCE(SUM(valor_modelo) FILTER (
            WHERE ${SQL_FORA_DO_SAQUE}
              AND gateway IS DISTINCT FROM 'stripe'
              AND DATE_TRUNC('month', created_at AT TIME ZONE 'America/Sao_Paulo') = DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')
          ), 0)
          + COALESCE(SUM(valor_modelo) FILTER (
            WHERE ${SQL_FORA_DO_SAQUE}
              AND gateway = 'stripe'
              AND disponivel_em IS NOT NULL AND disponivel_em <= NOW()
              AND DATE_TRUNC('month', disponivel_em AT TIME ZONE 'America/Sao_Paulo') = DATE_TRUNC('month', NOW() AT TIME ZONE 'America/Sao_Paulo')
          ), 0) AS ganhos_liberados_mes
        FROM transacoes_agency
        WHERE modelo_id = $1 AND status = 'pago'
      `, [modelo_id]),
      db.query(`
        SELECT ${pagosEfetivosSql('$1')} AS pagos
      `, [modelo_id]),
      db.query(`
        SELECT
          COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status IN ('pago','pendente')), 0) AS comprometidos,
          COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status = 'pendente'), 0) AS pendentes
        FROM saques WHERE modelo_id = $1
      `, [modelo_id]),
    ]);
    const ganhos_geral        = Number(ganhosRes.rows[0].ganhos_geral);
    const ganhos_liberados    = Number(ganhosRes.rows[0].ganhos_liberados);
    const ganhos_liberados_mes = Number(ganhosRes.rows[0].ganhos_liberados_mes);
    const pagos               = Number(pagosRes.rows[0].pagos);
    const comprometidos       = Number(saquesRes.rows[0].comprometidos);
    const saques_pendentes    = Number(saquesRes.rows[0].pendentes);
    const saldo_disponivel    = ganhos_liberados - pagos - comprometidos;
    res.json({ ganhos_geral, ganhos_liberados_mes, saques_pendentes, saldo_disponivel });
  } catch (err) {
    console.error("Erro saldo-modelo:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Histórico de saques de uma modelo (admin)
router.get("/saques-modelo/:id", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.params.id);
    const { rows } = await db.query(`
      SELECT
        id, valor, COALESCE(taxa_saque, 0) AS taxa_saque, status,
        motivo_rejeicao, saldo_disponivel_no_dia, pgto_tipo,
        TO_CHAR(solicitado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS solicitado_fmt,
        TO_CHAR(processado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS processado_fmt
      FROM saques
      WHERE modelo_id = $1
      ORDER BY solicitado_em DESC
      LIMIT 100
    `, [modelo_id]);
    res.json({ rows });
  } catch (err) {
    console.error("Erro saques-modelo:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Registrar saque em nome da modelo (admin) — fecho do mês, sem solicitação da modelo.
// Cria o saque como 'pendente' (sem taxa, sem limite semanal/mínimo); depois segue o fluxo normal de /processar.
router.post("/saques/registrar", authAdmin, async (req, res) => {
  try {
    const modelo_id = Number(req.body.modelo_id);
    const valorNum  = Math.round(Number(req.body.valor) * 100) / 100;
    // Mês que este saque fecha (YYYY-MM). Padrão: se registrado até o dia 10, é o mês anterior.
    let mesRef = String(req.body.mes_referencia || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mesRef)) {
      const hoje = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
      if (hoje.getDate() <= 10) hoje.setMonth(hoje.getMonth() - 1, 1);
      mesRef = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`;
    }
    if (!modelo_id) return res.status(400).json({ erro: 'Selecione a modelo' });
    if (!valorNum || valorNum <= 0) return res.status(400).json({ erro: 'Valor inválido' });
    if (await modeloPagaPelaAgencia(db, modelo_id)) {
      return res.status(403).json({ erro: 'Esta modelo é paga pela agência dela. Saque pela Velvet bloqueado.' });
    }

    const bancRes = await db.query(
      `SELECT * FROM modelo_dados_bancarios WHERE modelo_id=$1 AND status='aprovado' LIMIT 1`, [modelo_id]
    );
    if (!bancRes.rows.length) return res.status(400).json({ erro: 'Esta modelo não possui dados bancários aprovados.' });
    const banc = bancRes.rows[0];

    const pendRes = await db.query(`SELECT id FROM saques WHERE modelo_id=$1 AND status='pendente' LIMIT 1`, [modelo_id]);
    if (pendRes.rows.length) return res.status(400).json({ erro: `Esta modelo já possui o saque pendente #${pendRes.rows[0].id}. Processe ou rejeite antes.` });

    const [ganhosRes, pagosRes, saquesRes] = await Promise.all([
      db.query(`
        SELECT COALESCE(SUM(valor_modelo) FILTER (
          WHERE gateway IS DISTINCT FROM 'stripe' OR (disponivel_em IS NOT NULL AND disponivel_em <= NOW())
        ), 0) AS ganhos_disponiveis
        FROM transacoes_agency WHERE modelo_id=$1 AND status='pago' AND ${SQL_FORA_DO_SAQUE}
      `, [modelo_id]),
      db.query(`SELECT ${pagosEfetivosSql('$1')} AS pagos`, [modelo_id]),
      db.query(`
        SELECT COALESCE(SUM(valor + COALESCE(taxa_saque,0)) FILTER (WHERE status IN ('pago','pendente')), 0) AS comprometidos
        FROM saques WHERE modelo_id=$1
      `, [modelo_id]),
    ]);
    const saldoDisp = Number(ganhosRes.rows[0].ganhos_disponiveis) - Number(pagosRes.rows[0].pagos) - Number(saquesRes.rows[0].comprometidos);
    // Admin pode forçar (ex.: já transferiu o fecho do mês e o saldo do sistema diverge por ajustes de fechamentos antigos)
    if (valorNum > saldoDisp + 0.01 && !req.body.forcar) {
      return res.status(400).json({
        erro: `Saldo insuficiente. Saldo disponível: R$ ${saldoDisp.toFixed(2).replace('.', ',')}`,
        saldo_insuficiente: true, saldo_disponivel: saldoDisp
      });
    }

    const { rows } = await db.query(`
      INSERT INTO saques (modelo_id, valor, taxa_saque, chave_pix, pix_tipo, banco, agencia, conta, conta_tipo,
        titular_nome, titular_documento, pgto_tipo, saldo_disponivel_no_dia, admin_id, origem, mes_referencia)
      VALUES ($1,$2,0,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'contabilidade',$14::date)
      RETURNING id
    `, [
      modelo_id, valorNum,
      banc.pix_chave || null, banc.pix_tipo || null,
      banc.banco || null, banc.agencia || null, banc.conta || null, banc.conta_tipo || null,
      banc.titular_nome || null, banc.titular_documento || null,
      banc.tipo || 'pix', saldoDisp, req.user.id, `${mesRef}-01`
    ]);
    res.json({ ok: true, saque_id: rows[0].id });
  } catch (err) {
    console.error("Erro registrar saque (admin):", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Processar saque (marcar como pago + upload comprovante + enviar email)
router.post("/saques/:id/processar", authAdmin, upload.single("comprovante"), async (req, res) => {
  try {
    const { id } = req.params;

    // Buscar saque + dados da modelo
    const { rows } = await db.query(`
      SELECT s.*,
        m.nome AS modelo_nome, m.nome_exibicao,
        u.email AS modelo_email,
        md.nome_completo, md.endereco, md.cidade, md.estado
      FROM saques s
      LEFT JOIN modelos m ON m.id = s.modelo_id
      LEFT JOIN users   u ON u.id = m.user_id
      LEFT JOIN modelos_dados md ON md.modelo_id = s.modelo_id
      WHERE s.id = $1
    `, [id]);

    if (!rows.length) return res.status(404).json({ erro: 'Saque não encontrado' });
    const s = rows[0];

    if (s.status === 'pago') return res.status(400).json({ erro: 'Saque já processado' });
    if (s.status === 'rejeitado') return res.status(400).json({ erro: 'Saque rejeitado, não pode ser processado' });

    // Upload do comprovante (se enviado)
    let comprovante_url = null;
    if (req.file) {
      try {
        const key = `saques/${s.modelo_id}/${Date.now()}-comprovante-${req.file.originalname}`;
        await s3Privado.putObject({
          Bucket: process.env.R2_BUCKET_PRIVATE,
          Key: key,
          Body: req.file.buffer,
          ContentType: req.file.mimetype
        }).promise();
        comprovante_url = key;
      } catch (uploadErr) {
        console.warn('Upload comprovante saque falhou:', uploadErr.message);
      }
    }

    // Gerar PDF do recibo de saque
    let recibo_pdf_url = null;
    let pdfBuffer = null;
    try {
      pdfBuffer = await gerarReciboSaquePDF({ ...s, processado_em: new Date() });
      const pdfKey = `saques/${s.modelo_id}/${id}-recibo-saque.pdf`;
      await s3Privado.putObject({
        Bucket: process.env.R2_BUCKET_PRIVATE,
        Key: pdfKey,
        Body: pdfBuffer,
        ContentType: 'application/pdf'
      }).promise();
      recibo_pdf_url = pdfKey;
    } catch (pdfErr) {
      console.warn('Geração PDF saque falhou:', pdfErr.message);
    }

    // Atualizar DB
    await db.query(`
      UPDATE saques
      SET status = 'pago',
          processado_em  = NOW(),
          admin_id       = $2,
          comprovante_url = COALESCE($3, comprovante_url),
          recibo_pdf_url  = COALESCE($4, recibo_pdf_url)
      WHERE id = $1
    `, [id, req.user.id, comprovante_url, recibo_pdf_url]);

    // Enviar email com recibo + comprovante
    if (s.modelo_email) {
      try {
        const fmtBRL = v => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const nomeModelo = s.nome_completo || s.nome_exibicao || s.modelo_nome || 'Modelo';
        const saqueNum = String(s.id).padStart(6, '0');
        const dataHoje = new Date().toLocaleDateString('pt-BR');

        const anexos = [];
        if (pdfBuffer) {
          anexos.push({ filename: `recibo-saque-${saqueNum}.pdf`, content: pdfBuffer.toString('base64') });
        }
        // Comprovante de transferência
        if (req.file) {
          anexos.push({ filename: `comprovante-transferencia-${saqueNum}.${req.file.originalname.split('.').pop()}`, content: req.file.buffer.toString('base64') });
        }

        await _resendPagamentos.emails.send({
          from: 'Velvet <contato@velvet.lat>',
          to: s.modelo_email,
          subject: `💜 Saque processado — ${fmtBRL(s.valor)}`,
          html: `
            <div style="font-family:Arial,Helvetica,sans-serif;background:#f0ebfa;padding:32px 16px;color:#2d1f3d;">
              <div style="max-width:600px;margin:0 auto;">
                <div style="background:linear-gradient(135deg,#7B2CFF 0%,#a94cff 100%);border-radius:14px 14px 0 0;padding:20px 32px;text-align:center;">
                  <span style="color:#fff;font-size:20px;font-weight:800;letter-spacing:1px;">💜 Velvet</span>
                </div>
                <div style="background:#fff;padding:32px;border-radius:0 0 14px 14px;border:1px solid #e5d9ff;border-top:none;">
                  <h2 style="color:#7B2CFF;margin:0 0 16px;">Olá, ${nomeModelo}!</h2>
                  <p style="margin:0 0 16px;line-height:1.6;">O seu saque foi processado com sucesso. Segue o recibo e o comprovante de transferência em anexo.</p>
                  <table style="width:100%;border-collapse:collapse;margin:20px 0;font-size:14px;">
                    <tr style="background:#f9f5ff;">
                      <td style="padding:10px 14px;font-weight:600;color:#7B2CFF;">Saque Nº</td>
                      <td style="padding:10px 14px;">#${saqueNum}</td>
                    </tr>
                    <tr>
                      <td style="padding:10px 14px;font-weight:600;color:#7B2CFF;">Data</td>
                      <td style="padding:10px 14px;">${dataHoje}</td>
                    </tr>
                    <tr style="background:#f0fff4;">
                      <td style="padding:12px 14px;font-weight:700;color:#27a745;font-size:15px;">Valor transferido</td>
                      <td style="padding:12px 14px;font-weight:700;color:#27a745;font-size:15px;">${fmtBRL(s.valor)}</td>
                    </tr>
                  </table>
                  <p style="margin:16px 0 0;font-size:13px;color:#888;">Em caso de dúvidas, contacte <a href="mailto:contato@velvet.lat" style="color:#7B2CFF;">contato@velvet.lat</a></p>
                  <div style="margin-top:28px;padding-top:18px;border-top:1px solid #f0ebfa;text-align:center;">
                    <p style="margin:0;color:#6b5a7d;">Equipe Velvet 💜</p>
                  </div>
                </div>
              </div>
            </div>
          `,
          attachments: anexos
        });
      } catch (emailErr) {
        console.warn('Email saque não enviado:', emailErr.message);
      }
    }

    const recibo_pdf_signed_url = recibo_pdf_url
      ? s3Privado.getSignedUrl('getObject', { Bucket: process.env.R2_BUCKET_PRIVATE, Key: recibo_pdf_url, Expires: 300 })
      : null;

    res.json({ ok: true, id: Number(id), recibo_pdf_signed_url });
  } catch (err) {
    console.error("Erro processar saque:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

// Rejeitar saque
router.post("/saques/:id/rejeitar", authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { motivo } = req.body;

    const { rows } = await db.query(
      `UPDATE saques SET status='rejeitado', processado_em=NOW(), admin_id=$2, motivo_rejeicao=$3
       WHERE id=$1 AND status='pendente' RETURNING *`,
      [id, req.user.id, motivo || null]
    );

    if (!rows.length) return res.status(404).json({ erro: 'Saque não encontrado ou já processado' });

    const s = rows[0];

    // Notificar modelo por email
    const modeloRes = await db.query(
      `SELECT u.email, m.nome_exibicao, md.nome_completo
       FROM modelos m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN modelos_dados md ON md.modelo_id=m.id
       WHERE m.id=$1`, [s.modelo_id]
    );
    if (modeloRes.rows[0]?.email) {
      const me = modeloRes.rows[0];
      const fmtBRL = v => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const nome = me.nome_completo || me.nome_exibicao || 'Modelo';
      try {
        await _resendPagamentos.emails.send({
          from: 'Velvet <contato@velvet.lat>',
          to: me.email,
          subject: `Saque rejeitado — ${fmtBRL(s.valor)}`,
          html: `
            <div style="font-family:Arial,Helvetica,sans-serif;background:#f0ebfa;padding:32px 16px;color:#2d1f3d;">
              <div style="max-width:600px;margin:0 auto;">
                <div style="background:linear-gradient(135deg,#7B2CFF 0%,#a94cff 100%);border-radius:14px 14px 0 0;padding:20px 32px;text-align:center;">
                  <span style="color:#fff;font-size:20px;font-weight:800;">💜 Velvet</span>
                </div>
                <div style="background:#fff;padding:32px;border-radius:0 0 14px 14px;border:1px solid #e5d9ff;border-top:none;">
                  <h2 style="color:#7B2CFF;margin:0 0 16px;">Olá, ${nome}!</h2>
                  <p>O seu saque no valor de <strong>${fmtBRL(s.valor)}</strong> não pôde ser processado.</p>
                  ${motivo ? `<p style="background:#fff3cd;padding:12px;border-radius:8px;"><strong>Motivo:</strong> ${motivo}</p>` : ''}
                  <p style="font-size:13px;color:#888;">Em caso de dúvidas, contacte <a href="mailto:contato@velvet.lat" style="color:#7B2CFF;">contato@velvet.lat</a></p>
                </div>
              </div>
            </div>
          `
        });
      } catch (_) {}
    }

    // Remove da lista — saldo já volta automaticamente (query de saldo exclui status fora de pago/pendente)
    await db.query('DELETE FROM saques WHERE id=$1', [id]);

    res.json({ ok: true });
  } catch (err) {
    console.error("Erro rejeitar saque:", err);
    res.status(500).json({ erro: "Erro interno" });
  }
});

router.gerarReciboPDF = gerarReciboPDF;
module.exports = router;
