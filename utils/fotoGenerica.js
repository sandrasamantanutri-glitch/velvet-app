// Reconhece a silhueta cinza que o Instagram e o TikTok devolvem quando não há foto de perfil.
// Ela é toda cinza e quase só de dois tons; uma foto, mesmo em preto e branco, tem muitos.
const TAMANHO = 48;
const COR_MAXIMA = 14;       // diferença entre os canais: acima disto o ponto tem cor
const DISTANCIA_TOM = 10;    // pontos até esta distância contam como o mesmo tom
const COBERTURA_MINIMA = 0.88;

async function fotoGenerica(buffer) {
  let sharp;
  try { sharp = require("sharp"); } catch (_) { return false; }

  try {
    const { data } = await sharp(buffer)
      .flatten({ background: "#ffffff" })
      .resize(TAMANHO, TAMANHO, { fit: "fill" })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const total = TAMANHO * TAMANHO;
    const tons = new Array(256).fill(0);
    let coloridos = 0;
    for (let i = 0; i < total * 3; i += 3) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (Math.max(r, g, b) - Math.min(r, g, b) > COR_MAXIMA) coloridos++;
      tons[Math.round((r + g + b) / 3)]++;
    }
    if (coloridos / total > 0.02) return false;

    // Quanto da imagem cabe nos dois tons mais comuns
    const tirarMaior = () => {
      const pico = tons.indexOf(Math.max(...tons));
      let soma = 0;
      for (let t = Math.max(0, pico - DISTANCIA_TOM); t <= Math.min(255, pico + DISTANCIA_TOM); t++) {
        soma += tons[t];
        tons[t] = 0;
      }
      return { pico, soma };
    };
    const a = tirarMaior();
    const b = tirarMaior();
    // Os dois são cinza claro/branco: logotipos em preto e branco ficam de fora
    return (a.soma + b.soma) / total >= COBERTURA_MINIMA && Math.min(a.pico, b.pico) > 120;
  } catch (_) {
    return false; // formato que não dá para ler: trata como foto normal
  }
}

module.exports = { fotoGenerica };
