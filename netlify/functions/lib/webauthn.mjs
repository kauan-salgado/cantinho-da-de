// Face ID / biometria do portão: verificação de passkey (WebAuthn) sem dependência.
// Especificação: https://www.w3.org/TR/webauthn-2/  (§7.1 registro, §7.2 autenticação)
//
// O que este arquivo faz:
//   * desafio assinado e com prazo, sem guardar nada no banco (criarDesafio / desafioValido);
//   * link de ativação de uso único para quem não tem cadastro, ex.: família
//     (criarAtivacao / lerAtivacao; o "uso único" é garantido pelo banco);
//   * conferência do registro de um celular novo (verificarRegistro);
//   * conferência da assinatura na hora de abrir o portão (verificarAssinatura).
//
// O registro usa attestation "none": não há assinatura do fabricante a conferir, então a
// chave pública vem do próprio navegador (AuthenticatorAttestationResponse.getPublicKey(),
// em SPKI) em vez de ser extraída do CBOR. O que protege o portão é a assinatura feita a
// cada abertura, que só o celular ativado consegue produzir e só depois da biometria (UV).

import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto';

/** Prazo do desafio: tempo para a pessoa olhar para o celular e a resposta voltar. */
export const VALIDADE_DESAFIO_MS = 5 * 60 * 1000;
/** Prazo do link de ativação gerado pelo anfitrião. */
export const VALIDADE_ATIVACAO_MS = 7 * 24 * 60 * 60 * 1000;
export const TAMANHO_MAXIMO_ROTULO = 80;

/** Algoritmos aceitos (COSE): ES256 e RS256. */
export const ALGORITMOS = Object.freeze([-7, -257]);

const RE_BASE64URL = /^[A-Za-z0-9_-]+$/;
const RE_SELADO = /^[A-Za-z0-9_-]{1,600}\.[A-Za-z0-9_-]{43}$/;
const TAMANHO_MAXIMO_CAMPO = 2800; // caracteres em base64url (~2 KB)
const BIT_PRESENCA = 0x01; // UP: a pessoa tocou/confirmou
const BIT_VERIFICACAO = 0x04; // UV: biometria ou senha do aparelho conferida
const BIT_CREDENCIAL = 0x40; // AT: os dados da credencial nova vêm junto
const INICIO_CREDENCIAL = 37 + 16; // cabeçalho do authenticatorData + AAGUID

const derivar = (segredo, rotulo) => createHmac('sha256', segredo).update(rotulo).digest('hex');
/** Segredos próprios: desafio e ativação não servem como link do portão nem do cadastro. */
export const segredoDesafio = (segredoDoLink) => derivar(segredoDoLink, 'desafio-passkey');
export const segredoAtivacao = (segredoDoLink) => derivar(segredoDoLink, 'ativacao-passkey');

const sha256 = (dados) => createHash('sha256').update(dados).digest();
const assinar = (parte, segredo) => createHmac('sha256', segredo).update(parte).digest('base64url');

function iguais(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function selar(objeto, segredo) {
  const parte = Buffer.from(JSON.stringify(objeto)).toString('base64url');
  return `${parte}.${assinar(parte, segredo)}`;
}

// Devolve o objeto só se a assinatura confere; qualquer outra coisa vira null.
function abrir(texto, segredo) {
  if (typeof texto !== 'string' || !RE_SELADO.test(texto)) return null;
  const [parte, assinatura] = texto.split('.');
  if (!iguais(assinatura, assinar(parte, segredo))) return null;
  try {
    const objeto = JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'));
    return objeto !== null && typeof objeto === 'object' && !Array.isArray(objeto) ? objeto : null;
  } catch {
    return null;
  }
}

function exigirSegredo(segredo) {
  if (typeof segredo !== 'string' || segredo.length === 0) throw new TypeError('Segredo ausente');
}

/** Desafio preso à reserva e com prazo. É o texto que o celular assina. */
export function criarDesafio({ reservaId, agora = new Date(), segredo, aleatorio = randomBytes }) {
  exigirSegredo(segredo);
  return selar(
    {
      r: reservaId,
      x: agora.getTime() + VALIDADE_DESAFIO_MS,
      n: aleatorio(16).toString('base64url'),
    },
    segredoDesafio(segredo),
  );
}

export function desafioValido(desafio, { reservaId, agora = new Date(), segredo }) {
  exigirSegredo(segredo);
  const dados = abrir(desafio, segredoDesafio(segredo));
  if (!dados) return false;
  return dados.r === reservaId && Number.isSafeInteger(dados.x) && agora.getTime() <= dados.x;
}

/** Código de ativação para um celular sem cadastro (família, bloqueio manual). */
export function criarAtivacao({
  reservaId,
  rotulo,
  agora = new Date(),
  segredo,
  aleatorio = randomBytes,
}) {
  exigirSegredo(segredo);
  return selar(
    {
      r: reservaId,
      l: String(rotulo ?? '').slice(0, TAMANHO_MAXIMO_ROTULO),
      x: agora.getTime() + VALIDADE_ATIVACAO_MS,
      n: aleatorio(18).toString('base64url'),
    },
    segredoAtivacao(segredo),
  );
}

/** Devolve { codigo, rotulo } se o link de ativação vale para esta reserva; senão null. */
export function lerAtivacao(ativacao, { reservaId, agora = new Date(), segredo }) {
  exigirSegredo(segredo);
  const dados = abrir(ativacao, segredoAtivacao(segredo));
  if (!dados || dados.r !== reservaId) return null;
  if (!Number.isSafeInteger(dados.x) || agora.getTime() > dados.x) return null;
  if (typeof dados.n !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(dados.n)) return null;
  return { codigo: dados.n, rotulo: typeof dados.l === 'string' ? dados.l : '' };
}

function lerCampo(valor) {
  if (typeof valor !== 'string' || valor.length === 0 || valor.length > TAMANHO_MAXIMO_CAMPO) {
    return null;
  }
  return RE_BASE64URL.test(valor) ? Buffer.from(valor, 'base64url') : null;
}

const recusa = (motivo) => ({ ok: false, motivo });

// clientDataJSON: prova de que o navegador assinou ESTE desafio, NESTE site.
function conferirDadosDoCliente(bruto, { tipo, desafio, origem }) {
  let dados;
  try {
    dados = JSON.parse(bruto.toString('utf8'));
  } catch {
    return 'cliente_ilegivel';
  }
  if (dados === null || typeof dados !== 'object') return 'cliente_ilegivel';
  if (dados.type !== tipo) return 'tipo';
  const esperado = Buffer.from(desafio, 'utf8').toString('base64url');
  if (typeof dados.challenge !== 'string' || !iguais(dados.challenge, esperado)) return 'desafio';
  if (dados.origin !== origem) return 'origem';
  if (dados.crossOrigin === true) return 'origem';
  return null;
}

// authenticatorData: site certo (rpId), pessoa presente e biometria conferida.
function conferirDadosDoAutenticador(dados, { rpId, exigirCredencial }) {
  if (dados.length < 37) return 'autenticador_curto';
  if (!iguais(dados.subarray(0, 32), sha256(rpId))) return 'rp';
  const bits = dados[32];
  if (!(bits & BIT_PRESENCA)) return 'sem_presenca';
  if (!(bits & BIT_VERIFICACAO)) return 'sem_biometria';
  if (exigirCredencial && !(bits & BIT_CREDENCIAL)) return 'sem_credencial';
  return null;
}

function lerChavePublica(spki, algoritmo) {
  let chave;
  try {
    chave = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
  if (algoritmo === -7) {
    const ok = chave.asymmetricKeyType === 'ec' && chave.asymmetricKeyDetails?.namedCurve === 'prime256v1';
    return ok ? chave : null;
  }
  if (algoritmo === -257) {
    const ok = chave.asymmetricKeyType === 'rsa' && (chave.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
    return ok ? chave : null;
  }
  return null;
}

/**
 * Confere o cadastro de um celular novo. `credencial` é o que a página envia:
 * { id, clientDataJSON, authenticatorData, publicKey, alg }, tudo em base64url.
 * Devolve { ok: true, credencialId, chavePublica, algoritmo } ou { ok: false, motivo }.
 * Quem chama já validou o desafio (desafioValido).
 */
export function verificarRegistro({ credencial, desafio, origem }) {
  if (credencial === null || typeof credencial !== 'object') return recusa('malformado');
  const id = lerCampo(credencial.id);
  const cliente = lerCampo(credencial.clientDataJSON);
  const autenticador = lerCampo(credencial.authenticatorData);
  const spki = lerCampo(credencial.publicKey);
  if (!id || !cliente || !autenticador || !spki) return recusa('malformado');
  if (!ALGORITMOS.includes(credencial.alg)) return recusa('algoritmo');
  if (id.length < 16 || id.length > 1023) return recusa('malformado');

  const rpId = new URL(origem).hostname;
  const erro =
    conferirDadosDoCliente(cliente, { tipo: 'webauthn.create', desafio, origem }) ??
    conferirDadosDoAutenticador(autenticador, { rpId, exigirCredencial: true });
  if (erro) return recusa(erro);

  // O identificador declarado tem de ser o que o autenticador gravou.
  if (autenticador.length < INICIO_CREDENCIAL + 2) return recusa('autenticador_curto');
  const tamanho = autenticador.readUInt16BE(INICIO_CREDENCIAL);
  const gravado = autenticador.subarray(INICIO_CREDENCIAL + 2, INICIO_CREDENCIAL + 2 + tamanho);
  if (gravado.length !== tamanho || !iguais(gravado, id)) return recusa('credencial');

  if (!lerChavePublica(spki, credencial.alg)) return recusa('chave');
  return {
    ok: true,
    credencialId: id.toString('base64url'),
    chavePublica: spki.toString('base64url'),
    algoritmo: credencial.alg,
  };
}

/**
 * Confere a assinatura feita pelo celular na hora de abrir o portão. `resposta` é
 * { id, clientDataJSON, authenticatorData, signature } em base64url; `chavePublica` e
 * `algoritmo` vêm do banco. Devolve { ok: true } ou { ok: false, motivo }.
 */
export function verificarAssinatura({ resposta, desafio, origem, chavePublica, algoritmo }) {
  if (resposta === null || typeof resposta !== 'object') return recusa('malformado');
  const cliente = lerCampo(resposta.clientDataJSON);
  const autenticador = lerCampo(resposta.authenticatorData);
  const assinatura = lerCampo(resposta.signature);
  const spki = lerCampo(chavePublica);
  if (!cliente || !autenticador || !assinatura || !spki) return recusa('malformado');

  const rpId = new URL(origem).hostname;
  const erro =
    conferirDadosDoCliente(cliente, { tipo: 'webauthn.get', desafio, origem }) ??
    conferirDadosDoAutenticador(autenticador, { rpId, exigirCredencial: false });
  if (erro) return recusa(erro);

  const chave = lerChavePublica(spki, algoritmo);
  if (!chave) return recusa('chave');
  let confere = false;
  try {
    confere = verify('sha256', Buffer.concat([autenticador, sha256(cliente)]), chave, assinatura);
  } catch {
    confere = false;
  }
  return confere ? { ok: true } : recusa('assinatura');
}
