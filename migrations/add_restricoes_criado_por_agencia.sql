-- Restrições cliente -> modelo criadas pelas agências (além das criadas pelo admin).
-- criado_por continua sendo o admin; criado_por_agencia_id guarda a agência que criou.
ALTER TABLE cliente_modelo_restricoes
  ADD COLUMN IF NOT EXISTS criado_por_agencia_id INTEGER REFERENCES agencias(id) ON DELETE SET NULL;
