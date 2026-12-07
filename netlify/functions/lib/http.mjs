// Peças comuns às funções que recebem o token da reserva (portão e painel da casa):
// resposta JSON sem cache, leitura do corpo com limite e data no horário de Brasília.

/** Um token tem ~110 caracteres; nada do que o guia envia passa disso. */
export const TAMANHO_MAXIMO_CORPO = 1024; // bytes

/** Token inválido → [status HTTP, código de erro devolvido ao guia]. */
export const STATUS_POR_MOTIVO = Object.freeze({
  malformado: [400, 'token_malformado'],
  assinatura: [401, 'token_invalido'],
  antes_da_entrada: [403, 'fora_do_periodo'],
  depois_da_saida: [403, 'fora_do_periodo'],
});

const formatadorBrasilia = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** "AAAA-MM-DD HH:MM:SS" no horário de Brasília. */
export function emBrasilia(data) {
  const p = Object.fromEntries(formatadorBrasilia.formatToParts(data).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function responder(status, corpo, extras = {}) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extras,
    },
  });
}

export const falha = (status, error, extras) => responder(status, { success: false, error }, extras);

// Lê o corpo parando assim que passar do limite. Devolve null se exceder.
async function lerCorpoLimitado(req, limite) {
  const declarado = Number(req.headers.get('content-length'));
  if (Number.isFinite(declarado) && declarado > limite) return null;
  if (!req.body) return '';

  const leitor = req.body.getReader();
  const pedacos = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > limite) {
      await leitor.cancel().catch(() => {});
      return null;
    }
    pedacos.push(value);
  }
  return Buffer.concat(pedacos).toString('utf8');
}

/**
 * Corpo da requisição como objeto JSON. Devolve null se passar do limite, não for
 * JSON ou não for um objeto (lista, texto, número e null não servem).
 */
export async function lerObjetoJson(req, limite = TAMANHO_MAXIMO_CORPO) {
  let texto;
  try {
    texto = await lerCorpoLimitado(req, limite);
  } catch {
    return null;
  }
  if (texto === null) return null;
  try {
    const corpo = JSON.parse(texto);
    if (corpo === null || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
    return corpo;
  } catch {
    return null;
  }
}
