const bcrypt = require("bcrypt");

async function gerar() {
  const hash = await bcrypt.hash("SENHA AQUI", 10);
  console.log(hash);
}

gerar();
