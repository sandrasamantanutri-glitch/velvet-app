-- Visitas anónimas aos perfis, para o funil visitante → cadastro → VIP.
-- Não guarda IP: só um código aleatório gerado no navegador do visitante.
-- Uma pessoa conta uma vez por modelo por dia.

CREATE TABLE IF NOT EXISTS perfil_visitas (
  id           BIGSERIAL PRIMARY KEY,
  visitante_id VARCHAR(40)  NOT NULL,
  modelo_id    INTEGER      NOT NULL,
  origem       VARCHAR(100) NOT NULL DEFAULT 'direto',
  dia          DATE         NOT NULL DEFAULT CURRENT_DATE,
  cliente_id   INTEGER,                       -- preenchido quando o visitante se cadastra
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (visitante_id, modelo_id, dia)
);

CREATE INDEX IF NOT EXISTS idx_perfil_visitas_modelo_dia ON perfil_visitas (modelo_id, dia);
CREATE INDEX IF NOT EXISTS idx_perfil_visitas_dia        ON perfil_visitas (dia);
