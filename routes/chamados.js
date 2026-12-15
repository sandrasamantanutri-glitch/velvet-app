// Chamados: as agências pedem alterações, melhorias, correções e relatam erros à
// administração da Velvet. Fases: aberto -> em_tratamento -> fechado.
// Duas rotas com a mesma base de dados:
//   agenciaRouter  -> /agency/dashboard/chamados   (só os chamados da própria agência)
//   adminRouter    -> /admin/dashboard/chamados    (todos; só o admin muda a fase)
const express = require("express");
const AWS = require("aws-sdk");
const multer = require("multer");
const multerS3 = require("multer-s3");
const crypto = require("crypto");

const STATUS = ["aberto", "em_tratamento", "fechado"];
const TIPOS = ["alteracao", "melhoria", "correcao", "erro", "outro"];
const TIPO_LABEL = {
  alteracao: "Alteração", melhoria: "Melhoria", correcao: "Correção", erro: "Erro", outro: "Outro"
};
const MAX_ARQUIVO = 50 * 1024 * 1024; // 50MB (vídeos)
const MAX_ARQUIVOS = 5;
const TIPO_MIME_OK = /^(image\/|video\/|text\/|application\/(pdf|zip|x-zip-compressed|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.|vnd\.oasis\.opendocument\.|json|rtf))/;

const MIGRACAO = `
  CREATE TABLE IF NOT EXISTS chamados (
    id            SERIAL PRIMARY KEY,
    agencia_id    INTEGER NOT NULL REFERENCES agencias(id) ON DELETE CASCADE,
    tipo          TEXT NOT NULL DEFAULT 'outro',
    titulo        TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'aberto',
    criado_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fechado_em    TIMESTAMPTZ
  );
  CREATE TABLE IF NOT EXISTS chamado_mensagens (
    id         SERIAL PRIMARY KEY,
    chamado_id INTEGER NOT NULL REFERENCES chamados(id) ON DELETE CASCADE,
    autor      TEXT NOT NULL,
    texto      TEXT,
    criado_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS chamado_anexos (
    id          SERIAL PRIMARY KEY,
    chamado_id  INTEGER NOT NULL REFERENCES chamados(id) ON DELETE CASCADE,
    mensagem_id INTEGER REFERENCES chamado_mensagens(id) ON DELETE CASCADE,
    nome        TEXT NOT NULL,
    chave       TEXT NOT NULL,
    mime        TEXT,
    tamanho     BIGINT,
    criado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_chamados_agencia ON chamados(agencia_id, criado_em DESC);
  CREATE INDEX IF NOT EXISTS idx_chamados_status  ON chamados(status);
  CREATE INDEX IF NOT EXISTS idx_chamado_msgs     ON chamado_mensagens(chamado_id);
  CREATE INDEX IF NOT EXISTS idx_chamado_anexos   ON chamado_anexos(chamado_id);
`;

const nomeOriginal = f => {
  // multer entrega o nome em latin1; recupera os acentos
  try { return Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 200); }
  catch (_) { return String(f.originalname || "arquivo").slice(0, 200); }
};

module.exports = function criarChamados(db, auth, authAdmin, authAgencia, criarNotificacaoAdmin) {
  const s3 = new AWS.S3({
    endpoint: new AWS.Endpoint(process.env.R2_ENDPOINT),
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    region: "auto",
    signatureVersion: "v4",
    s3ForcePathStyle: true
  });

  const upload = multer({
    storage: multerS3({
      s3,
      bucket: process.env.R2_BUCKET_PRIVATE,
      contentType: multerS3.AUTO_CONTENT_TYPE,
      key: (req, file, cb) => {
        const ext = (file.originalname.split(".").pop() || "bin").replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "bin";
        const dono = req.agencia ? `ag${req.agencia.id}` : "admin";
        cb(null, `chamados/${dono}/${Date.now()}-${crypto.randomBytes(5).toString("hex")}.${ext}`);
      }
    }),
    limits: { fileSize: MAX_ARQUIVO, files: MAX_ARQUIVOS },
    fileFilter: (req, file, cb) => {
      if (TIPO_MIME_OK.test(file.mimetype || "")) return cb(null, true);
      cb(new Error("Tipo de arquivo não permitido. Envie imagem, vídeo, PDF ou documento."));
    }
  }).array("arquivos", MAX_ARQUIVOS);

  // multer com resposta de erro amigável
  const receberArquivos = (req, res, next) => {
    upload(req, res, err => {
      if (!err) return next();
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Arquivo maior que 50 MB."
        : err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE" ? `No máximo ${MAX_ARQUIVOS} arquivos por envio.`
        : err.message || "Erro no upload";
      res.status(400).json({ erro: msg });
    });
  };

  let pronto = null;
  const migrar = () => {
    if (!pronto) pronto = db.query(MIGRACAO).catch(e => { pronto = null; throw e; });
    return pronto;
  };

  const assinar = a => ({
    id: a.id,
    nome: a.nome,
    mime: a.mime,
    tamanho: Number(a.tamanho) || 0,
    url: s3.getSignedUrl("getObject", {
      Bucket: process.env.R2_BUCKET_PRIVATE,
      Key: a.chave,
      Expires: 600,
      ResponseContentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(a.nome)}`
    })
  });

  async function carregarChamado(id, agenciaId) {
    const { rows } = await db.query(
      `SELECT c.*, a.nome AS agencia_nome
         FROM chamados c JOIN agencias a ON a.id = c.agencia_id
        WHERE c.id = $1 AND ($2::int IS NULL OR c.agencia_id = $2)`,
      [id, agenciaId]
    );
    if (!rows.length) return null;
    const chamado = rows[0];
    const msgs = await db.query(
      "SELECT id, autor, texto, criado_em FROM chamado_mensagens WHERE chamado_id = $1 ORDER BY criado_em, id",
      [id]
    );
    const anexos = await db.query(
      "SELECT id, mensagem_id, nome, chave, mime, tamanho FROM chamado_anexos WHERE chamado_id = $1 ORDER BY id",
      [id]
    );
    chamado.mensagens = msgs.rows.map(m => ({
      ...m,
      anexos: anexos.rows.filter(a => a.mensagem_id === m.id).map(assinar)
    }));
    chamado.tipo_label = TIPO_LABEL[chamado.tipo] || chamado.tipo;
    return chamado;
  }

  // Grava a mensagem e os anexos enviados junto
  async function gravarMensagem(chamadoId, autor, texto, files) {
    const { rows } = await db.query(
      "INSERT INTO chamado_mensagens (chamado_id, autor, texto) VALUES ($1, $2, $3) RETURNING id",
      [chamadoId, autor, texto || null]
    );
    const mensagemId = rows[0].id;
    for (const f of files || []) {
      await db.query(
        `INSERT INTO chamado_anexos (chamado_id, mensagem_id, nome, chave, mime, tamanho)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [chamadoId, mensagemId, nomeOriginal(f), f.key, f.mimetype || null, f.size || null]
      );
    }
    await db.query("UPDATE chamados SET atualizado_em = NOW() WHERE id = $1", [chamadoId]);
    return mensagemId;
  }

  const idValido = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

  // Lista comum (agenciaId null = todas)
  async function listar(req, agenciaId) {
    const params = [agenciaId];
    const cond = ["($1::int IS NULL OR c.agencia_id = $1)"];
    if (STATUS.includes(req.query.status)) { params.push(req.query.status); cond.push(`c.status = $${params.length}`); }
    if (!agenciaId && idValido(req.query.agencia_id)) { params.push(Number(req.query.agencia_id)); cond.push(`c.agencia_id = $${params.length}`); }
    if (req.query.q) { params.push(`%${String(req.query.q).slice(0, 80)}%`); cond.push(`(c.titulo ILIKE $${params.length} OR a.nome ILIKE $${params.length})`); }

    const { rows } = await db.query(
      `SELECT c.id, c.agencia_id, a.nome AS agencia_nome, c.tipo, c.titulo, c.status,
              c.criado_em, c.atualizado_em, c.fechado_em,
              (SELECT COUNT(*) FROM chamado_anexos x WHERE x.chamado_id = c.id)::int AS anexos,
              (SELECT autor FROM chamado_mensagens m WHERE m.chamado_id = c.id ORDER BY m.criado_em DESC, m.id DESC LIMIT 1) AS ultimo_autor
         FROM chamados c JOIN agencias a ON a.id = c.agencia_id
        WHERE ${cond.join(" AND ")}
        ORDER BY (c.status = 'fechado') ASC, c.atualizado_em DESC
        LIMIT 300`,
      params
    );
    const resumo = await db.query(
      `SELECT status, COUNT(*)::int AS n FROM chamados WHERE ($1::int IS NULL OR agencia_id = $1) GROUP BY status`,
      [agenciaId]
    );
    return {
      chamados: rows.map(r => ({ ...r, tipo_label: TIPO_LABEL[r.tipo] || r.tipo })),
      resumo: Object.fromEntries(STATUS.map(s => [s, resumo.rows.find(x => x.status === s)?.n || 0]))
    };
  }

  // ================= AGÊNCIA =================
  const agenciaRouter = express.Router();
  agenciaRouter.use(auth, authAgencia, async (req, res, next) => {
    try { await migrar(); next(); }
    catch (e) { console.error("Migração chamados:", e.message); res.status(500).json({ erro: "Erro interno" }); }
  });

  agenciaRouter.get("/", async (req, res) => {
    try { res.json(await listar(req, req.agencia.id)); }
    catch (e) { console.error("Erro listar chamados:", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  agenciaRouter.post("/", receberArquivos, async (req, res) => {
    try {
      const tipo = TIPOS.includes(req.body.tipo) ? req.body.tipo : "outro";
      const titulo = String(req.body.titulo || "").trim().slice(0, 150);
      const descricao = String(req.body.descricao || "").trim().slice(0, 8000);
      if (!titulo) return res.status(400).json({ erro: "Informe o título do chamado." });
      if (!descricao && !(req.files || []).length) return res.status(400).json({ erro: "Descreva o pedido ou anexe um arquivo." });

      const { rows } = await db.query(
        "INSERT INTO chamados (agencia_id, tipo, titulo) VALUES ($1, $2, $3) RETURNING id",
        [req.agencia.id, tipo, titulo]
      );
      const id = rows[0].id;
      await gravarMensagem(id, "agencia", descricao, req.files);

      await criarNotificacaoAdmin(db, req.app.get("io"), {
        tipo: "chamado",
        referencia_id: id,
        titulo: "Novo chamado aberto",
        mensagem: `${req.agencia.nome} — ${TIPO_LABEL[tipo]}: ${titulo}`
      });

      res.status(201).json({ ok: true, id });
    } catch (e) {
      console.error("Erro abrir chamado:", e);
      res.status(500).json({ erro: "Erro interno" });
    }
  });

  agenciaRouter.get("/:id", async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const c = id && await carregarChamado(id, req.agencia.id);
      if (!c) return res.status(404).json({ erro: "Chamado não encontrado" });
      res.json(c);
    } catch (e) { console.error("Erro ver chamado:", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  agenciaRouter.post("/:id/mensagens", receberArquivos, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const c = id && await carregarChamado(id, req.agencia.id);
      if (!c) return res.status(404).json({ erro: "Chamado não encontrado" });
      if (c.status === "fechado") return res.status(400).json({ erro: "Chamado fechado. Abra um novo chamado se precisar." });

      const texto = String(req.body.texto || "").trim().slice(0, 8000);
      if (!texto && !(req.files || []).length) return res.status(400).json({ erro: "Escreva uma mensagem ou anexe um arquivo." });
      await gravarMensagem(id, "agencia", texto, req.files);

      await criarNotificacaoAdmin(db, req.app.get("io"), {
        tipo: "chamado",
        referencia_id: id,
        titulo: "Nova mensagem em chamado",
        mensagem: `${req.agencia.nome} — ${c.titulo}`
      });
      res.json({ ok: true });
    } catch (e) { console.error("Erro responder chamado:", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  // ================= ADMIN =================
  const adminRouter = express.Router();
  adminRouter.use(auth, authAdmin, async (req, res, next) => {
    try { await migrar(); next(); }
    catch (e) { console.error("Migração chamados:", e.message); res.status(500).json({ erro: "Erro interno" }); }
  });

  adminRouter.get("/", async (req, res) => {
    try { res.json(await listar(req, null)); }
    catch (e) { console.error("Erro listar chamados (admin):", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  adminRouter.get("/:id", async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const c = id && await carregarChamado(id, null);
      if (!c) return res.status(404).json({ erro: "Chamado não encontrado" });
      res.json(c);
    } catch (e) { console.error("Erro ver chamado (admin):", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  adminRouter.put("/:id/status", async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const status = req.body?.status;
      if (!id || !STATUS.includes(status)) return res.status(400).json({ erro: "Status inválido" });
      const { rowCount } = await db.query(
        `UPDATE chamados
            SET status = $2::text, atualizado_em = NOW(),
                fechado_em = CASE WHEN $2::text = 'fechado' THEN NOW() ELSE NULL END
          WHERE id = $1`,
        [id, status]
      );
      if (!rowCount) return res.status(404).json({ erro: "Chamado não encontrado" });
      res.json({ ok: true });
    } catch (e) { console.error("Erro mudar status do chamado:", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  // Resposta do admin (opcionalmente já muda a fase)
  adminRouter.post("/:id/mensagens", receberArquivos, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const c = id && await carregarChamado(id, null);
      if (!c) return res.status(404).json({ erro: "Chamado não encontrado" });

      const texto = String(req.body.texto || "").trim().slice(0, 8000);
      if (!texto && !(req.files || []).length) return res.status(400).json({ erro: "Escreva uma mensagem ou anexe um arquivo." });
      await gravarMensagem(id, "admin", texto, req.files);

      if (STATUS.includes(req.body.status) && req.body.status !== c.status) {
        await db.query(
          `UPDATE chamados
              SET status = $2::text, fechado_em = CASE WHEN $2::text = 'fechado' THEN NOW() ELSE NULL END
            WHERE id = $1`,
          [id, req.body.status]
        );
      }
      res.json({ ok: true });
    } catch (e) { console.error("Erro responder chamado (admin):", e); res.status(500).json({ erro: "Erro interno" }); }
  });

  return { agenciaRouter, adminRouter, migrar };
};
