// Modo suporte: o admin entra no perfil de uma modelo com um token que leva "imp_admin".
// Aqui ficam as ações que só a própria modelo pode fazer.
const jwt = require("jsonwebtoken");

const ROTAS_SO_DA_MODELO = [
  // dinheiro e dados bancários
  "/api/modelo/sacar",
  "/api/modelo/saques/:id/cancelar",
  "/api/modelo/dados-bancarios",
  "/api/modelo/dados-bancarios/alterar",
  "/api/modelo/dados-bancarios/solicitar",
  // dados pessoais, termos, contrato, documentos e conta
  "/api/modelo/dados",
  "/api/usuario/dados",
  "/api/modelo/aceite-termos",
  "/api/verificacao",
  "/api/verificacao/contrato/assinar",
  "/api/conta/excluir",
  // avisos: inscrever ligaria este navegador à conta dela; desinscrever desligaria os dela
  "/api/notificacoes/inscrever",
  "/api/notificacoes/inscrever-dispositivo",
  "/api/notificacoes/desinscrever"
];

function emModoSuporte(req) {
  const [tipo, token] = (req.headers.authorization || "").split(" ");
  if (tipo !== "Bearer" || !token) return false;
  try {
    return !!jwt.verify(token, process.env.JWT_SECRET).imp_admin;
  } catch (_) {
    return false; // token inválido: quem recusa é a autenticação da rota
  }
}

module.exports = function aplicarModoSuporte(app) {
  app.all(ROTAS_SO_DA_MODELO, (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method) || !emModoSuporte(req)) return next();
    const mensagem = "Não permitido no modo suporte: só a própria modelo pode fazer isto.";
    res.status(403).json({ erro: mensagem, error: mensagem });
  });

  // O logout normal invalida todas as sessões da modelo; o do suporte só fecha a do admin
  app.post("/api/logout", (req, res, next) => emModoSuporte(req) ? res.json({ ok: true }) : next());
};
