// Reações e comentários dos posts Premium.
// Privacidade: cada cliente vê só a própria conversa; a modelo dona vê todas.
const express = require("express");
const rateLimit = require("express-rate-limit");
const { registrarLog } = require("../utils/securityLog");

const TIPOS = ["coracao", "fogo", "joia"];
const MAX_TEXTO = 500;
// links, e-mails, @usuários e telefones (negociação fora da plataforma)
const CONTATO = /(https?:\/\/|www\.|\b[\w-]+\.(com|net|org|br|me|io|app|link|ly)\b|@\w{3,}|(\d[\s().\-]*){8,})/i;

// Acesso do cliente $2 ao post p: pagou e não tem restrição
const PAGOU = (cliente) => `
  EXISTS (SELECT 1 FROM premium_unlocks pu
           WHERE pu.premium_post_id = p.id AND pu.cliente_id = ${cliente} AND pu.status = 'pago')
  AND NOT EXISTS (SELECT 1 FROM cliente_modelo_restricoes r
           WHERE r.cliente_id = ${cliente} AND r.modelo_id = p.modelo_id)`;

const idValido = (v) => /^[1-9]\d{0,14}$/.test(String(v));

// modoAgencia: a agência age como a modelo (escolhida por ?modelo_id=), com os mesmos registos
module.exports = function premiumInteracoesRouter(db, auth, modoAgencia = false) {
  const router = express.Router();

  const limite = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    keyGenerator: (req) => `${modoAgencia ? "ag" : "u"}${req.user.id}`,
    message: { error: "muitas_tentativas" }
  });

  const rota = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      console.error("Erro interações premium:", err);
      res.status(500).json({ error: "erro_interno" });
    }
  };

  // Identifica quem está logado (cliente ou modelo)
  router.use(auth, async (req, res, next) => {
    try {
      if (modoAgencia) {
        if (req.user.role !== "agencia") return res.status(403).json({ error: "sem_acesso" });
        const modeloId = req.query.modelo_id;
        if (!idValido(modeloId)) return res.status(403).json({ error: "sem_acesso" });
        const m = await db.query(
          `SELECT id FROM modelos WHERE id = $1 AND agencia_id = $2 LIMIT 1`,
          [modeloId, req.user.id]
        );
        if (!m.rowCount) return res.status(403).json({ error: "sem_acesso" });
        req.ator = { role: "modelo", id: m.rows[0].id };
        return next();
      }
      const { role, id } = req.user;
      if (role !== "cliente" && role !== "modelo") {
        return res.status(403).json({ error: "sem_acesso" });
      }
      const tabela = role === "cliente" ? "clientes" : "modelos";
      const r = await db.query(
        `SELECT x.id FROM ${tabela} x JOIN users u ON u.id = x.user_id
          WHERE x.user_id = $1 AND u.ativo AND u.bloqueado IS NOT TRUE LIMIT 1`,
        [id]
      );
      if (!r.rowCount) return res.status(403).json({ error: "sem_acesso" });
      req.ator = { role, id: r.rows[0].id };
      next();
    } catch (err) {
      console.error("Erro interações premium (auth):", err);
      res.status(500).json({ error: "erro_interno" });
    }
  });

  // Post ativo ao qual o ator tem acesso; exigirVip vale para interagir como cliente
  async function acessoPost(ator, postId, exigirVip) {
    if (!idValido(postId)) return false;
    if (ator.role === "modelo") {
      const r = await db.query(
        `SELECT 1 FROM premium_posts p WHERE p.id = $1 AND p.ativo = true AND p.modelo_id = $2`,
        [postId, ator.id]
      );
      return r.rowCount > 0;
    }
    const vip = exigirVip
      ? `AND EXISTS (SELECT 1 FROM vip_subscriptions v
           WHERE v.cliente_id = $2 AND v.modelo_id = p.modelo_id
             AND v.ativo = true AND v.expiration_at > NOW())`
      : "";
    const r = await db.query(
      `SELECT 1 FROM premium_posts p
        WHERE p.id = $1 AND p.ativo = true AND ${PAGOU("$2")} ${vip}`,
      [postId, ator.id]
    );
    return r.rowCount > 0;
  }

  function lerTexto(req, res) {
    const texto = typeof req.body?.texto === "string" ? req.body.texto.trim() : "";
    if (!texto || texto.length > MAX_TEXTO) {
      res.status(400).json({ error: "texto_invalido" });
      return null;
    }
    // a restrição de contato vale para os dois lados
    if (CONTATO.test(texto)) {
      res.status(400).json({ error: "contato_proibido" });
      return null;
    }
    return texto;
  }

  const semAcesso = (res) => res.status(403).json({ error: "sem_acesso" });

  // Registro permanente do que o cliente escreveu, para o admin (segurança e contestações)
  async function logComentario(req, tipo, rotulo, c, texto) {
    const r = await db.query(
      `SELECT cl.nome, p.modelo_id FROM clientes cl
         JOIN premium_posts p ON p.id = $2
        WHERE cl.id = $1`,
      [c.cliente_id, c.premium_post_id]
    );
    await registrarLog(db, {
      tipo,
      cliente_id: c.cliente_id,
      modelo_id: r.rows[0]?.modelo_id,
      // o número do comentário fica no fim: a migration usa isso para não duplicar
      descricao: `${rotulo}: "${texto}" | cliente: ${r.rows[0]?.nome || "—"} | cliente_id: ${c.cliente_id} | post: ${c.premium_post_id} | comentário: #${c.id}`,
      ip: req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || null,
      user_agent: req.headers["user-agent"]?.slice(0, 500) || null
    });
  }

  router.get("/:postId", rota(async (req, res) => {
    const { ator } = req;
    const { postId } = req.params;
    if (!(await acessoPost(ator, postId, false))) return semAcesso(res);

    const ehModelo = ator.role === "modelo";
    // A modelo não vê interações de quem perdeu o acesso (chargeback/restrição)
    const filtro = (a) => ehModelo
      ? `EXISTS (SELECT 1 FROM premium_posts p WHERE p.id = ${a}.premium_post_id AND ${PAGOU(`${a}.cliente_id`)})`
      : `${a}.cliente_id = $2`;
    const params = ehModelo ? [postId] : [postId, ator.id];
    const nome = `COALESCE(NULLIF(cd.username, ''), NULLIF(cd.nome_exibicao, ''), 'Membro')`;

    const [comentarios, reacoes] = await Promise.all([
      db.query(
        `SELECT c.id, c.autor, c.parent_id, c.texto, c.criado_em, c.editado_em, ${nome} AS nome
           FROM premium_comentarios c
           LEFT JOIN clientes_dados cd ON cd.cliente_id = c.cliente_id
          WHERE c.premium_post_id = $1 AND c.excluido_em IS NULL AND ${filtro("c")}
          ORDER BY c.criado_em, c.id`,
        params
      ),
      db.query(
        `SELECT x.tipo, ${nome} AS nome
           FROM premium_reacoes x
           LEFT JOIN clientes_dados cd ON cd.cliente_id = x.cliente_id
          WHERE x.premium_post_id = $1 AND ${filtro("x")}
          ORDER BY x.criado_em`,
        params
      )
    ]);

    const podeInteragir = ehModelo || (await acessoPost(ator, postId, true));

    res.json({
      papel: ator.role,
      pode_interagir: podeInteragir,
      minha_reacao: ehModelo ? null : reacoes.rows[0]?.tipo || null,
      reacoes: ehModelo ? reacoes.rows : [],
      comentarios: comentarios.rows.map((c) => ({ ...c, meu: c.autor === ator.role }))
    });
  }));

  // Uma reação por cliente: outra troca, a mesma remove
  router.post("/:postId/reacao", limite, rota(async (req, res) => {
    const { ator } = req;
    const { postId } = req.params;
    const tipo = req.body?.tipo;
    if (!TIPOS.includes(tipo)) return res.status(400).json({ error: "tipo_invalido" });
    if (ator.role !== "cliente" || !(await acessoPost(ator, postId, true))) return semAcesso(res);

    const apagada = await db.query(
      `DELETE FROM premium_reacoes WHERE premium_post_id = $1 AND cliente_id = $2 AND tipo = $3`,
      [postId, ator.id, tipo]
    );
    if (apagada.rowCount) return res.json({ minha_reacao: null });

    await db.query(
      `INSERT INTO premium_reacoes (premium_post_id, cliente_id, tipo) VALUES ($1, $2, $3)
       ON CONFLICT (premium_post_id, cliente_id) DO UPDATE SET tipo = EXCLUDED.tipo, criado_em = NOW()`,
      [postId, ator.id, tipo]
    );
    res.json({ minha_reacao: tipo });
  }));

  // Cliente comenta; modelo só responde a um comentário de cliente
  router.post("/:postId/comentarios", limite, rota(async (req, res) => {
    const { ator } = req;
    const { postId } = req.params;
    if (!(await acessoPost(ator, postId, true))) return semAcesso(res);
    const texto = lerTexto(req, res);
    if (texto === null) return;

    let clienteId = ator.id;
    let parentId = null;
    if (ator.role === "modelo") {
      parentId = req.body?.parent_id;
      if (!idValido(parentId)) return res.status(400).json({ error: "comentario_invalido" });
      const pai = await db.query(
        `SELECT cliente_id FROM premium_comentarios
          WHERE id = $1 AND premium_post_id = $2 AND autor = 'cliente' AND excluido_em IS NULL`,
        [parentId, postId]
      );
      if (!pai.rowCount) return res.status(404).json({ error: "comentario_invalido" });
      clienteId = pai.rows[0].cliente_id;
    }

    const r = await db.query(
      `INSERT INTO premium_comentarios (premium_post_id, cliente_id, autor, parent_id, texto)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [postId, clienteId, ator.role, parentId, texto]
    );
    if (ator.role === "cliente") {
      await logComentario(req, "comentario_premium", "Comentário premium",
        { id: r.rows[0].id, cliente_id: clienteId, premium_post_id: postId }, texto);
    }
    res.status(201).json({ id: r.rows[0].id });
  }));

  async function buscarComentario(id) {
    if (!idValido(id)) return null;
    const r = await db.query(
      `SELECT id, premium_post_id, cliente_id, autor, texto FROM premium_comentarios
        WHERE id = $1 AND excluido_em IS NULL`,
      [id]
    );
    return r.rows[0] || null;
  }

  // Só o autor edita
  router.put("/comentarios/:id", limite, rota(async (req, res) => {
    const { ator } = req;
    const c = await buscarComentario(req.params.id);
    if (!c) return res.status(404).json({ error: "comentario_invalido" });
    const ehAutor = c.autor === ator.role &&
      (ator.role === "modelo" || Number(c.cliente_id) === Number(ator.id));
    if (!ehAutor || !(await acessoPost(ator, c.premium_post_id, true))) return semAcesso(res);
    const texto = lerTexto(req, res);
    if (texto === null) return;

    await db.query(
      `UPDATE premium_comentarios SET texto = $2, editado_em = NOW() WHERE id = $1`,
      [c.id, texto]
    );
    if (c.autor === "cliente") {
      // guarda o texto anterior: editar não apaga a prova
      await logComentario(req, "comentario_premium_editado", "Comentário premium editado",
        c, `${c.texto}" → "${texto}`);
    }
    res.json({ ok: true });
  }));

  // Cliente apaga o próprio (mesmo sem VIP); modelo apaga qualquer um dos seus posts.
  // Nada é removido do banco: o comentário (e as respostas) só ficam inativos.
  router.delete("/comentarios/:id", limite, rota(async (req, res) => {
    const { ator } = req;
    const c = await buscarComentario(req.params.id);
    if (!c) return res.status(404).json({ error: "comentario_invalido" });

    const pode = ator.role === "modelo"
      ? await acessoPost(ator, c.premium_post_id, false)
      : c.autor === "cliente" && Number(c.cliente_id) === Number(ator.id);
    if (!pode) return semAcesso(res);

    await db.query(
      `UPDATE premium_comentarios SET excluido_em = NOW(), excluido_por = $2
        WHERE (id = $1 OR parent_id = $1) AND excluido_em IS NULL`,
      [c.id, ator.role]
    );
    if (c.autor === "cliente") {
      await logComentario(req, "comentario_premium_excluido",
        `Comentário premium excluído pelo(a) ${ator.role}`, c, c.texto);
    }
    res.json({ ok: true });
  }));

  return router;
};
