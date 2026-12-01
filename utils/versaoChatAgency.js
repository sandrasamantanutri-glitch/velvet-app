// Versão da tela chat-agency: impressão digital dos arquivos que ela carrega.
// Muda só quando algum deles muda (reiniciar o servidor sem alterar nada não recarrega ninguém).
// Calculada uma vez, na subida do servidor.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ARQUIVOS = [
  "chat-agency.html",
  "js/chat-agency.js",
  "js/chatter-sessao.js",
  "js/auto-atualizar.js",
  "js/header.js",
  "i18n.js",
  "css/header.css",
  "css/chatmodelo.css",
  "css/chat.css"
];

function calcularVersao(pastaPublica) {
  const hash = crypto.createHash("sha1");
  for (const arquivo of ARQUIVOS) {
    try {
      hash.update(arquivo).update(fs.readFileSync(path.join(pastaPublica, arquivo)));
    } catch (err) {
      console.warn("Versão do chat-agency: não li", arquivo, err.code || err.message);
    }
  }
  return hash.digest("hex").slice(0, 12);
}

module.exports = { calcularVersao, ARQUIVOS };
