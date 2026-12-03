-- Reações e comentários nos posts Premium
CREATE TABLE IF NOT EXISTS premium_reacoes (
  premium_post_id BIGINT      NOT NULL REFERENCES premium_posts(id) ON DELETE CASCADE,
  cliente_id      BIGINT      NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  tipo            TEXT        NOT NULL CHECK (tipo IN ('coracao', 'fogo', 'joia')),
  criado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (premium_post_id, cliente_id)
);

-- cliente_id identifica a conversa (cliente + modelo); autor diz quem escreveu
CREATE TABLE IF NOT EXISTS premium_comentarios (
  id              BIGSERIAL   PRIMARY KEY,
  premium_post_id BIGINT      NOT NULL REFERENCES premium_posts(id) ON DELETE CASCADE,
  cliente_id      BIGINT      NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  autor           TEXT        NOT NULL CHECK (autor IN ('cliente', 'modelo')),
  parent_id       BIGINT      REFERENCES premium_comentarios(id) ON DELETE CASCADE,
  texto           TEXT        NOT NULL CHECK (char_length(texto) BETWEEN 1 AND 500),
  criado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  editado_em      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_premium_comentarios_post
  ON premium_comentarios (premium_post_id, cliente_id, criado_em);
