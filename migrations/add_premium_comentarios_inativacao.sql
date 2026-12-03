-- Exclusão de comentário Premium passa a apenas inativar
ALTER TABLE premium_comentarios ADD COLUMN IF NOT EXISTS excluido_em  TIMESTAMPTZ;
ALTER TABLE premium_comentarios ADD COLUMN IF NOT EXISTS excluido_por TEXT;

-- Registra em log os comentários de clientes feitos antes desta mudança
INSERT INTO security_logs (tipo, cliente_id, modelo_id, descricao, created_at)
SELECT 'comentario_premium', c.cliente_id, p.modelo_id,
       format('Comentário premium: "%s" | cliente: %s | cliente_id: %s | post: %s | comentário: #%s',
              c.texto, COALESCE(cl.nome, '—'), c.cliente_id, c.premium_post_id, c.id),
       c.criado_em
  FROM premium_comentarios c
  JOIN premium_posts p ON p.id = c.premium_post_id
  LEFT JOIN clientes cl ON cl.id = c.cliente_id
 WHERE c.autor = 'cliente'
   AND NOT EXISTS (SELECT 1 FROM security_logs s
                    WHERE s.tipo = 'comentario_premium' AND s.cliente_id = c.cliente_id
                      AND s.descricao LIKE '%| comentário: #' || c.id);
