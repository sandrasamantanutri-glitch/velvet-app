-- Chamados das agências para a administração da Velvet.
-- O servidor também cria estas tabelas sozinho na primeira chamada (routes/chamados.js).
CREATE TABLE IF NOT EXISTS chamados (
  id            SERIAL PRIMARY KEY,
  agencia_id    INTEGER NOT NULL REFERENCES agencias(id) ON DELETE CASCADE,
  tipo          TEXT NOT NULL DEFAULT 'outro',   -- alteracao | melhoria | correcao | erro | outro
  titulo        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'aberto',  -- aberto | em_tratamento | fechado
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fechado_em    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS chamado_mensagens (
  id         SERIAL PRIMARY KEY,
  chamado_id INTEGER NOT NULL REFERENCES chamados(id) ON DELETE CASCADE,
  autor      TEXT NOT NULL,                      -- agencia | admin
  texto      TEXT,
  criado_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chamado_anexos (
  id          SERIAL PRIMARY KEY,
  chamado_id  INTEGER NOT NULL REFERENCES chamados(id) ON DELETE CASCADE,
  mensagem_id INTEGER REFERENCES chamado_mensagens(id) ON DELETE CASCADE,
  nome        TEXT NOT NULL,
  chave       TEXT NOT NULL,                     -- caminho no bucket privado
  mime        TEXT,
  tamanho     BIGINT,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chamados_agencia ON chamados(agencia_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_chamados_status  ON chamados(status);
CREATE INDEX IF NOT EXISTS idx_chamado_msgs     ON chamado_mensagens(chamado_id);
CREATE INDEX IF NOT EXISTS idx_chamado_anexos   ON chamado_anexos(chamado_id);

ALTER TABLE chamados          ENABLE ROW LEVEL SECURITY;
ALTER TABLE chamado_mensagens ENABLE ROW LEVEL SECURITY;
ALTER TABLE chamado_anexos    ENABLE ROW LEVEL SECURITY;
