-- Link de convite: a modelo que se cadastra por ele já entra vinculada à agência.
ALTER TABLE agencias ADD COLUMN IF NOT EXISTS codigo_convite TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agencias_codigo_convite ON agencias(codigo_convite) WHERE codigo_convite IS NOT NULL;
