-- Agência que representa as modelos (recebe a parte delas e paga por fora)
-- + parceria: outra agência ganha um percentual sobre as vendas dela.
-- Não altera percentuais nem vendas já registradas.

BEGIN;

ALTER TABLE agencias
  ADD COLUMN IF NOT EXISTS representa_modelos  BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS agencia_parceira_id INTEGER REFERENCES agencias(id),
  ADD COLUMN IF NOT EXISTS percentual_parceira NUMERIC(6,4) NOT NULL DEFAULT 0;

ALTER TABLE transacoes_agency
  ADD COLUMN IF NOT EXISTS agencia_parceira_id INTEGER,
  ADD COLUMN IF NOT EXISTS parceira_fee        NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pago_pela_agencia   BOOLEAN NOT NULL DEFAULT false;

-- Preenche as colunas novas no momento da venda. Se a modelo não tem agência,
-- ou a agência não tem parceira nem representa as modelos, ficam os padrões
-- (NULL, 0, false) e a venda é gravada exatamente como antes.
CREATE OR REPLACE FUNCTION preencher_parceria_agencia() RETURNS trigger AS $$
DECLARE
  regra RECORD;
BEGIN
  SELECT a.representa_modelos, a.agencia_parceira_id, a.percentual_parceira
    INTO regra
    FROM modelos m
    JOIN agencias a ON a.id = m.agencia_id
   WHERE m.id = NEW.modelo_id;

  IF FOUND THEN
    NEW.pago_pela_agencia := regra.representa_modelos;

    IF regra.agencia_parceira_id IS NOT NULL AND regra.percentual_parceira > 0 THEN
      NEW.agencia_parceira_id := regra.agencia_parceira_id;
      NEW.parceira_fee := COALESCE(ROUND((NEW.valor_bruto * regra.percentual_parceira)::numeric, 2), 0);
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_parceria_agencia ON transacoes_agency;
CREATE TRIGGER trg_parceria_agencia
  BEFORE INSERT ON transacoes_agency
  FOR EACH ROW EXECUTE FUNCTION preencher_parceria_agencia();

COMMIT;

-- ------------------------------------------------------------------
-- DEPOIS de criar a AGE no admin (modelo 80, agência 0, plataforma 10)
-- e ANTES de vincular modelos a ela, rodar com os IDs reais:
--
--   SELECT id, nome FROM agencias ORDER BY nome;
--
--   UPDATE agencias
--      SET representa_modelos  = true,
--          agencia_parceira_id = <ID_DA_CONECTA>,
--          percentual_parceira = 0.10
--    WHERE id = <ID_DA_AGE>;
-- ------------------------------------------------------------------
