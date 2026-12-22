-- 1) Ganhos como parceira gravados no fechamento mensal da agência
--    [{ agencia_id, nome, vendas, ganho }]. NULL = calculado na consulta.
-- 2) Só a AGE paga as próprias modelos. Nas demais agências quem paga é a Velvet,
--    então as vendas delas voltam a contar no saldo das modelos.

BEGIN;

ALTER TABLE fechamento_mensal_agency
  ADD COLUMN IF NOT EXISTS parceria_detalhe JSONB;

UPDATE agencias
   SET representa_modelos = false
 WHERE representa_modelos = true
   AND nome <> 'AGE';

UPDATE transacoes_agency t
   SET pago_pela_agencia = false
  FROM modelos m
  JOIN agencias a ON a.id = m.agencia_id
 WHERE m.id = t.modelo_id
   AND t.pago_pela_agencia = true
   AND a.nome <> 'AGE';

COMMIT;

-- Conferência: só a AGE deve aparecer com true
SELECT id, nome, representa_modelos FROM agencias ORDER BY nome;
