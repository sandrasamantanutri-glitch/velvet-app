const bcrypt = require("bcrypt");

async function gerar() {
  const hash = await bcrypt.hash("@gE2027##", 10);
  console.log(hash);
}

gerar();
