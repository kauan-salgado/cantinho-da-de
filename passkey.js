// Face ID / biometria do portão, lado do celular (passkey, WebAuthn).
// Conversa com /api/passkey e com o autenticador do aparelho (navigator.credentials).
// A biometria nunca sai do celular: o servidor recebe só uma assinatura.

const ENDPOINT = '/api/passkey';
const PREFIXO_LOCAL = 'cdd-faceid:';
/** O servidor aceita o desafio por 5 min; pedimos outro antes disso. */
export const VALIDADE_OPCOES_MS = 4 * 60 * 1000;
const TEMPO_DA_BIOMETRIA_MS = 60_000;

export function paraBase64Url(dados) {
  const bytes = dados instanceof Uint8Array ? dados : new Uint8Array(dados);
  let binario = '';
  for (const byte of bytes) binario += String.fromCharCode(byte);
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function deBase64Url(texto) {
  const base64 = texto.replace(/-/g, '+').replace(/_/g, '/');
  const binario = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binario, (letra) => letra.charCodeAt(0));
}

const emBytes = (texto) => new TextEncoder().encode(texto);

/** Convite do anfitrião no link: ...#portao=<token>&ativar=<código>. */
export function lerAtivacaoDoHash(hash) {
  if (typeof hash !== 'string') return null;
  const parametros = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const ativacao = parametros.get('ativar');
  return ativacao && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ativacao) ? ativacao : null;
}

export function suportaBiometria(janela = globalThis) {
  return (
    typeof janela.PublicKeyCredential === 'function' &&
    typeof janela.navigator?.credentials?.create === 'function' &&
    typeof janela.navigator?.credentials?.get === 'function'
  );
}

// Lembrete local de que este celular já foi ativado nesta reserva. Não é segurança
// (quem decide é o servidor): só escolhe qual tela mostrar primeiro.
const chaveLocal = (token) => `${PREFIXO_LOCAL}${token.split('.')[0]}`;

export function celularJaAtivado(token, armazenamento = globalThis.localStorage) {
  try {
    return armazenamento?.getItem(chaveLocal(token)) === '1';
  } catch {
    return false;
  }
}

export function lembrarAtivacao(token, ativado, armazenamento = globalThis.localStorage) {
  try {
    if (ativado) armazenamento?.setItem(chaveLocal(token), '1');
    else armazenamento?.removeItem(chaveLocal(token));
  } catch {
    // Navegação privada pode recusar: o portão continua funcionando, só pergunta de novo.
  }
}

export function mensagemErroBiometria(codigo) {
  const mensagens = {
    sem_suporte:
      'Este navegador não oferece Face ID ou digital. Abra o link no Safari (iPhone) ou no Chrome (Android), com o bloqueio de tela ativado.',
    biometria_cancelada: 'A confirmação por Face ID ou digital não foi concluída. Toque de novo para tentar.',
    cpf_nao_confere: 'Este CPF não está na lista de hóspedes desta reserva. Confira os números e tente de novo.',
    ja_ativado: 'Já existe um celular ativado para essa pessoa. Para trocar de aparelho, peça à anfitriã para liberar.',
    ativacao_invalida: 'Este convite não vale mais. Peça um novo link à anfitriã.',
    ativacao_bloqueada:
      'Muitas tentativas com CPF que não confere. A ativação fica travada por 1 hora; se precisar antes, fale com a anfitriã.',
    celular_nao_ativado: 'Este celular ainda não foi ativado para o portão.',
    biometria_necessaria: 'O portão só abre com o Face ID ou a digital deste celular.',
    biometria_invalida: 'Não foi possível confirmar a biometria. Tente de novo.',
    desafio_invalido: 'A confirmação demorou demais. Toque de novo.',
    biometria_indisponivel: 'A confirmação por biometria está fora do ar no momento.',
    falha_na_biometria: 'Não foi possível conferir a biometria agora.',
    fora_do_periodo:
      'Este link só funciona durante a estadia, das 14h do dia do check-in até as 11h do dia do check-out.',
    muitas_tentativas: 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.',
  };
  return mensagens[codigo] ?? 'Não foi possível concluir agora.';
}

async function chamar(corpo, fetchFn) {
  try {
    const resposta = await fetchFn(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    if (resposta.status === 429) return { ok: false, erro: 'muitas_tentativas' };
    const dados = await resposta.json().catch(() => null);
    if (dados?.success === true) return { ok: true, dados };
    return { ok: false, erro: typeof dados?.error === 'string' ? dados.error : 'resposta_invalida' };
  } catch {
    return { ok: false, erro: 'falha_na_rede' };
  }
}

/** Nome de quem tem este CPF na reserva: { ok, nome, ativado } ou { ok: false, erro }. */
export async function identificarHospede(token, cpf, fetchFn = globalThis.fetch) {
  const resultado = await chamar({ token, acao: 'identificar', cpf }, fetchFn);
  if (!resultado.ok) return resultado;
  if (typeof resultado.dados.nome !== 'string') return { ok: false, erro: 'resposta_invalida' };
  return { ok: true, nome: resultado.dados.nome, ativado: resultado.dados.ativado === true };
}

/** Desafio + credenciais + contagem da reserva (sem nomes). `em` marca quando foi pedido. */
export async function pedirOpcoes(token, ativacao = null, fetchFn = globalThis.fetch, agora = Date.now) {
  const resultado = await chamar({ token, acao: 'opcoes', ...(ativacao ? { ativacao } : {}) }, fetchFn);
  if (!resultado.ok) return resultado;
  const d = resultado.dados;
  if (typeof d.desafio !== 'string' || typeof d.rpId !== 'string') {
    return { ok: false, erro: 'resposta_invalida' };
  }
  return {
    ok: true,
    opcoes: {
      desafio: d.desafio,
      rpId: d.rpId,
      rpNome: typeof d.rpNome === 'string' ? d.rpNome : 'Cantinho da Dê',
      credenciais: Array.isArray(d.credenciais) ? d.credenciais.filter((c) => typeof c === 'string') : [],
      cadastrados: Number.isInteger(d.cadastrados) ? d.cadastrados : 0,
      ativados: Number.isInteger(d.ativados) ? d.ativados : 0,
      convite: d.convite ?? null,
      em: agora(),
    },
  };
}

export const opcoesVencidas = (opcoes, agora = Date.now()) =>
  !opcoes || agora - opcoes.em > VALIDADE_OPCOES_MS;

export function montarCriacao(opcoes, nome, aleatorio = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return {
    publicKey: {
      rp: { id: opcoes.rpId, name: opcoes.rpNome },
      user: { id: aleatorio(16), name: nome || 'Hóspede', displayName: nome || 'Hóspede' },
      challenge: emBytes(opcoes.desafio),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      // "platform": o próprio celular (Face ID / digital), não uma chave USB nem outro aparelho.
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'required',
      },
      excludeCredentials: opcoes.credenciais.map((id) => ({ type: 'public-key', id: deBase64Url(id) })),
      attestation: 'none',
      timeout: TEMPO_DA_BIOMETRIA_MS,
    },
  };
}

export function montarLeitura(opcoes) {
  return {
    publicKey: {
      rpId: opcoes.rpId,
      challenge: emBytes(opcoes.desafio),
      allowCredentials: opcoes.credenciais.map((id) => ({
        type: 'public-key',
        id: deBase64Url(id),
        transports: ['internal', 'hybrid'],
      })),
      userVerification: 'required',
      timeout: TEMPO_DA_BIOMETRIA_MS,
    },
  };
}

/**
 * Ativa ESTE celular. `quem` é { cpf } (hóspede) ou { ativacao } (convite).
 * Devolve { ok: true } ou { ok: false, erro }.
 */
export async function ativarCelular({
  token,
  opcoes,
  quem,
  nome = '',
  credenciais = globalThis.navigator?.credentials,
  fetchFn = globalThis.fetch,
}) {
  let criada;
  try {
    criada = await credenciais.create(montarCriacao(opcoes, nome));
  } catch (erro) {
    // InvalidStateError: este aparelho já tem uma credencial desta reserva.
    return { ok: false, erro: erro?.name === 'InvalidStateError' ? 'ja_ativado' : 'biometria_cancelada' };
  }
  const resposta = criada?.response;
  if (!resposta || typeof resposta.getPublicKey !== 'function') return { ok: false, erro: 'sem_suporte' };
  const chave = resposta.getPublicKey();
  if (!chave) return { ok: false, erro: 'sem_suporte' };

  const resultado = await chamar(
    {
      token,
      acao: 'registrar',
      desafio: opcoes.desafio,
      ...quem,
      credencial: {
        id: paraBase64Url(criada.rawId),
        clientDataJSON: paraBase64Url(resposta.clientDataJSON),
        authenticatorData: paraBase64Url(resposta.getAuthenticatorData()),
        publicKey: paraBase64Url(chave),
        alg: resposta.getPublicKeyAlgorithm(),
      },
    },
    fetchFn,
  );
  return resultado.ok ? { ok: true } : { ok: false, erro: resultado.erro };
}

/** Pede o Face ID e devolve a assinatura para mandar junto com o pedido de abertura. */
export async function assinarAbertura(opcoes, credenciais = globalThis.navigator?.credentials) {
  if (opcoes.credenciais.length === 0) return { ok: false, erro: 'celular_nao_ativado' };
  let lida;
  try {
    lida = await credenciais.get(montarLeitura(opcoes));
  } catch {
    return { ok: false, erro: 'biometria_cancelada' };
  }
  if (!lida?.response) return { ok: false, erro: 'biometria_cancelada' };
  return {
    ok: true,
    desafio: opcoes.desafio,
    passkey: {
      id: paraBase64Url(lida.rawId),
      clientDataJSON: paraBase64Url(lida.response.clientDataJSON),
      authenticatorData: paraBase64Url(lida.response.authenticatorData),
      signature: paraBase64Url(lida.response.signature),
    },
  };
}
