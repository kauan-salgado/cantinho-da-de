import {
  assinarAbertura,
  ativarCelular,
  celularJaAtivado,
  identificarHospede,
  lembrarAtivacao,
  lerAtivacaoDoHash,
  mensagemErroBiometria,
  opcoesVencidas,
  pedirOpcoes,
  suportaBiometria,
} from './passkey.js';

const ENDPOINT_PORTAO = '/api/abrir-portao';
/** Erros da biometria que têm mensagem própria (os demais caem na mensagem geral do portão). */
const ERROS_DE_BIOMETRIA = new Set([
  'sem_suporte',
  'biometria_cancelada',
  'celular_nao_ativado',
  'biometria_necessaria',
  'biometria_invalida',
  'desafio_invalido',
  'biometria_indisponivel',
  'falha_na_biometria',
]);
/** O portão só abre com o celular perto da casa: o que pode dar errado com a localização. */
const MENSAGENS_DE_LOCALIZACAO = Object.freeze({
  localizacao_negada:
    'O portão só abre com o celular perto da casa, e para isso precisamos da sua localização. ' +
    'No iPhone: Ajustes > Privacidade e Segurança > Serviços de Localização > Safari > "Durante o Uso do App". ' +
    'No Android: toque no cadeado ao lado do endereço do site > Permissões > Localização > Permitir. ' +
    'Depois toque de novo.',
  localizacao_imprecisa:
    'O celular não conseguiu uma localização precisa. Chegue perto do portão, em área aberta, e toque de novo. ' +
    'No iPhone, confira se "Localização Precisa" está ligada em Ajustes > Privacidade e Segurança > ' +
    'Serviços de Localização > Safari.',
  longe_do_portao: 'Aproxime-se do portão para abrir.',
  localizacao_indisponivel:
    'Não foi possível obter a sua localização agora. Confira se a localização (GPS) do celular está ligada e toque de novo.',
  localizacao_necessaria:
    'Não foi possível obter a sua localização agora. Confira se a localização (GPS) do celular está ligada e toque de novo.',
  sem_localizacao:
    'Este navegador não informa a localização. Abra o link no Safari (iPhone) ou no Chrome (Android).',
});
/** Acima disto nem vale mandar ao servidor: ele recusaria (mesmo limite de lib/local.mjs). */
export const PRECISAO_MAXIMA_M = 100;
const ESPERA_DA_LOCALIZACAO_MS = 10_000;
const IDADE_MAXIMA_DA_LOCALIZACAO_MS = 10_000;
const PERMISSAO_NEGADA = 1; // GeolocationPositionError.PERMISSION_DENIED
/** Falhas que se resolvem tocando de novo: não mandam a pessoa ligar para a anfitriã. */
const ERROS_PARA_TENTAR_DE_NOVO = new Set([
  'biometria_cancelada',
  'desafio_invalido',
  'celular_nao_ativado',
  ...Object.keys(MENSAGENS_DE_LOCALIZACAO),
]);
const INTERVALO_DE_RENOVACAO_MS = 60_000;
const TAMANHO_DO_CPF = 11;
const ERRO_RESPOSTA_INVALIDA = 'resposta_invalida';
const ERRO_REDE = 'falha_na_rede';

export function mensagemErroPortao(codigo) {
  if (codigo === 'fora_do_periodo') {
    return 'Este link só funciona durante a estadia, do horário do check-in até o horário do check-out.';
  }
  if (codigo === 'muitas_tentativas') {
    return 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.';
  }
  if (Object.hasOwn(MENSAGENS_DE_LOCALIZACAO, codigo)) return MENSAGENS_DE_LOCALIZACAO[codigo];
  if (ERROS_DE_BIOMETRIA.has(codigo)) return mensagemErroBiometria(codigo);
  return 'Não foi possível abrir o portão agora.';
}

/**
 * Pede a posição do celular, para o servidor conferir se está perto da casa.
 * A posição só segue no pedido de abertura; a página não guarda nem mostra.
 * @returns {Promise<{ ok: true, local: { lat: number, lng: number, precisao: number } } | { ok: false, erro: string }>}
 */
export function obterLocal(geo = globalThis.navigator?.geolocation) {
  if (!geo || typeof geo.getCurrentPosition !== 'function') {
    return Promise.resolve({ ok: false, erro: 'sem_localizacao' });
  }
  return new Promise((resolver) => {
    geo.getCurrentPosition(
      (posicao) => {
        const { latitude, longitude, accuracy } = posicao?.coords ?? {};
        if (![latitude, longitude, accuracy].every(Number.isFinite)) {
          resolver({ ok: false, erro: 'localizacao_indisponivel' });
        } else if (accuracy > PRECISAO_MAXIMA_M) {
          resolver({ ok: false, erro: 'localizacao_imprecisa' });
        } else {
          resolver({ ok: true, local: { lat: latitude, lng: longitude, precisao: accuracy } });
        }
      },
      (erro) => {
        resolver({
          ok: false,
          erro: erro?.code === PERMISSAO_NEGADA ? 'localizacao_negada' : 'localizacao_indisponivel',
        });
      },
      {
        enableHighAccuracy: true,
        timeout: ESPERA_DA_LOCALIZACAO_MS,
        maximumAge: IDADE_MAXIMA_DA_LOCALIZACAO_MS,
      },
    );
  });
}

export function lerTokenDoHash(hash) {
  if (typeof hash !== 'string') return null;

  const parametros = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const token = parametros.get('portao');
  return token && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ? token : null;
}

export function criarTrava(ms, agora = Date.now) {
  let liberaEm = -Infinity;
  return function tentar() {
    const instante = typeof agora === 'function' ? agora() : agora;
    if (instante < liberaEm) return false;
    liberaEm = instante + ms;
    return true;
  };
}

export function proximoEstado(estado, evento) {
  if (evento.tipo === 'toque') {
    if (estado.status === 'enviando' || evento.agora < estado.trava) return estado;
    return { status: 'enviando', trava: evento.agora + 10_000, erro: null };
  }

  if (evento.tipo === 'resposta' && estado.status === 'enviando') {
    return evento.ok
      ? { ...estado, status: 'acionado', erro: null }
      : { ...estado, status: 'erro', erro: evento.erro };
  }

  if (evento.tipo === 'tempo' && evento.agora >= estado.trava) {
    if (estado.status === 'acionado') return { status: 'parado', trava: 0, erro: null };
    if (estado.status === 'erro' && estado.trava !== 0) return { ...estado, trava: 0 };
  }
  return estado;
}

/**
 * `biometria` é { desafio, passkey } vindo de assinarAbertura e `local` é { lat, lng, precisao }
 * vindo de obterLocal; sem qualquer um dos dois o servidor recusa.
 */
export async function pedirAbertura(token, fetchFn = globalThis.fetch, biometria = null, local = null) {
  try {
    const resposta = await fetchFn(ENDPOINT_PORTAO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        ...(biometria ? { desafio: biometria.desafio, passkey: biometria.passkey } : {}),
        ...(local ? { local } : {}),
      }),
    });
    if (resposta.status === 429) {
      return { ok: false, erro: 'muitas_tentativas' };
    }
    let dados;
    try {
      dados = await resposta.json();
    } catch {
      return { ok: false, erro: ERRO_RESPOSTA_INVALIDA };
    }

    if (dados?.success === true) return { ok: true };
    if (dados?.success === false && typeof dados.error === 'string') {
      return { ok: false, erro: dados.error };
    }
    return { ok: false, erro: ERRO_RESPOSTA_INVALIDA };
  } catch {
    return { ok: false, erro: ERRO_REDE };
  }
}

function iniciarInterfacePortao() {
  const bloco = document.querySelector('#portao');
  const botao = document.querySelector('#portao-abrir');
  const estado = document.querySelector('#portao-estado');
  if (!bloco || !botao || !estado) return;

  const painel = document.querySelector('#portao-ativar');
  const painelTexto = document.querySelector('#portao-ativar-texto');
  const painelCampos = document.querySelector('#portao-ativar-campos');
  const textoQuem = document.querySelector('#portao-quem');
  const campoCpf = document.querySelector('#portao-cpf');
  const botaoAtivar = document.querySelector('#portao-ativar-botao');
  const botaoJaAtivei = document.querySelector('#portao-ja-ativei');
  const botaoTrocar = document.querySelector('#portao-trocar');

  let opcoes = null;
  let ativacao = null;
  let modo = 'abrir';
  let ativando = false;
  let renovacao;
  let ultimoErro = null;
  /** Quem o CPF digitado identificou: { cpf, nome, ativado } ou null. */
  let identificado = null;
  /** Só oferece "Ativar este celular" depois que uma abertura falha na biometria. */
  let aberturaFalhou = false;
  /** A localização já foi permitida neste navegador? Consultado ao abrir a página, fora do toque. */
  let localPermitido = false;
  globalThis.navigator?.permissions
    ?.query({ name: 'geolocation' })
    .then((permissao) => {
      localPermitido = permissao.state === 'granted';
    })
    .catch(() => {});

  const conviteValido = () => Boolean(ativacao && opcoes?.convite?.valido);

  const cpfDigitado = () => campoCpf.value.replace(/\D/g, '');

  function mostrarQuem(texto) {
    if (!textoQuem) return;
    textoQuem.textContent = texto;
    textoQuem.hidden = texto === '';
  }

  // O botão de ativar só libera depois que o CPF identificou alguém desta reserva.
  function atualizarAtivar() {
    const pronto = conviteValido() || Boolean(identificado && !identificado.ativado);
    botaoAtivar.setAttribute('aria-disabled', pronto && !ativando ? 'false' : 'true');
  }

  // Com os 11 números digitados, pergunta ao servidor de quem é o CPF.
  async function identificarPeloCpf() {
    const cpf = cpfDigitado();
    if (identificado?.cpf === cpf) return;
    identificado = null;
    mostrarQuem('');
    atualizarAtivar();
    if (cpf.length !== TAMANHO_DO_CPF) {
      estado.textContent = '';
      return;
    }
    estado.textContent = 'Conferindo o CPF…';
    const pedido = token;
    const resultado = await identificarHospede(pedido, cpf);
    if (pedido !== token || cpfDigitado() !== cpf) return;
    if (!resultado.ok) {
      estado.textContent = mensagemErroBiometria(resultado.erro);
      return;
    }
    identificado = { cpf, nome: resultado.nome, ativado: resultado.ativado };
    mostrarQuem(resultado.nome);
    estado.textContent = resultado.ativado
      ? mensagemErroBiometria('ja_ativado')
      : 'Agora toque em "Ativar Face ID neste celular".';
    atualizarAtivar();
  }

  // Decide o que aparece: o botão de abrir ou o painel de ativar este celular.
  function mostrarModo() {
    if (!painel) return;
    const ativar = modo === 'ativar';
    painel.hidden = !ativar;
    botao.hidden = ativar;
    if (botaoTrocar) botaoTrocar.hidden = ativar || !opcoes || !aberturaFalhou;
    if (!ativar) return;

    const temCredencial = (opcoes?.credenciais.length ?? 0) > 0;
    const cadastrados = opcoes?.cadastrados ?? 0;
    const temQuemAtivar = cadastrados > (opcoes?.ativados ?? 0);
    if (botaoJaAtivei) botaoJaAtivei.hidden = !temCredencial;
    if (conviteValido()) {
      painelCampos.hidden = true;
      painelTexto.textContent =
        `Convite da anfitriã para ${opcoes.convite.nome}. O portão abre com o Face ID ou a digital ` +
        'deste celular: ative uma vez e pronto.';
      atualizarAtivar();
      return;
    }
    painelCampos.hidden = !temQuemAtivar;
    atualizarAtivar();
    if (ativacao) {
      painelTexto.textContent = 'Este convite não vale mais. Peça um novo link à anfitriã.';
    } else if (cadastrados === 0) {
      painelTexto.textContent =
        'Por segurança, o portão abre com o Face ID ou a digital do celular de cada hóspede. ' +
        'Primeiro faça o pré-check-in pelo link que a anfitriã enviou; depois volte aqui para ativar.';
    } else if (!temQuemAtivar) {
      painelTexto.textContent =
        'Todos os hóspedes desta reserva já ativaram um celular. Para trocar de aparelho, peça à anfitriã para liberar.';
    } else {
      painelTexto.textContent =
        'Por segurança, o portão abre com o Face ID ou a digital do seu celular. ' +
        'Ative uma vez neste aparelho: digite o CPF que você informou no pré-check-in.';
    }
  }

  function escolherModo() {
    const lembrado = celularJaAtivado(token);
    const temCredencial = (opcoes?.credenciais.length ?? 0) > 0;
    modo = lembrado && temCredencial ? 'abrir' : 'ativar';
    mostrarModo();
  }

  // Pede o desafio (e a lista) ao servidor. `silencioso`: renovação em segundo plano.
  async function carregarOpcoes({ silencioso = false } = {}) {
    const pedido = token;
    const resultado = await pedirOpcoes(pedido, ativacao);
    if (pedido !== token) return false;
    if (!resultado.ok) {
      opcoes = null;
      if (!silencioso) {
        mensagemErro = mensagemErroPortao(resultado.erro);
        ultimoErro = resultado.erro;
        mostrarFalha();
      }
      return false;
    }
    opcoes = resultado.opcoes;
    return true;
  }

  async function prepararBiometria() {
    if (!suportaBiometria()) {
      botao.setAttribute('aria-disabled', 'true');
      mensagemErro = mensagemErroBiometria('sem_suporte');
      ultimoErro = 'sem_suporte';
      mostrarFalha();
      return;
    }
    if (await carregarOpcoes()) escolherModo();
    clearInterval(renovacao);
    renovacao = setInterval(() => {
      if (document.visibilityState === 'visible' && opcoesVencidas(opcoes) && !ativando) {
        carregarOpcoes({ silencioso: true }).then((ok) => ok && modo === 'ativar' && mostrarModo());
      }
    }, INTERVALO_DE_RENOVACAO_MS);
  }

  async function ativarEsteCelular() {
    if (ativando || !opcoes || botaoAtivar.getAttribute('aria-disabled') === 'true') return;
    let quem;
    let nome;
    if (conviteValido()) {
      quem = { ativacao };
      nome = opcoes.convite.nome;
    } else {
      if (cpfDigitado().length !== TAMANHO_DO_CPF) {
        estado.textContent = 'Digite os 11 números do seu CPF.';
        campoCpf.focus();
        return;
      }
      if (!identificado || identificado.cpf !== cpfDigitado() || identificado.ativado) return;
      quem = { cpf: identificado.cpf };
      nome = identificado.nome;
    }

    ativando = true;
    botaoAtivar.setAttribute('aria-disabled', 'true');
    botaoAtivar.textContent = 'Ativando…';
    estado.textContent = 'Confirme com o Face ID ou a digital quando o celular pedir.';
    const resultado = await ativarCelular({ token, opcoes, quem, nome });
    ativando = false;
    botaoAtivar.textContent = 'Ativar Face ID neste celular';
    // Face ID cancelado: a pessoa continua identificada e só toca de novo. Nos outros
    // casos (sucesso, CPF recusado, já ativado) o CPF precisa ser conferido outra vez.
    if (resultado.erro !== 'biometria_cancelada') identificado = null;

    await carregarOpcoes({ silencioso: true });
    if (resultado.ok) {
      lembrarAtivacao(token, true);
      campoCpf.value = '';
      mostrarQuem('');
      aberturaFalhou = false;
      modo = 'abrir';
      mostrarModo();
      atualizarBotao();
      estado.textContent = 'Celular ativado. Para abrir, toque no botão e confirme com o Face ID ou a digital.';
      return;
    }
    if (!identificado) mostrarQuem('');
    mostrarModo();
    estado.textContent = mensagemErroBiometria(resultado.erro);
  }

  botaoAtivar?.addEventListener('click', ativarEsteCelular);
  campoCpf?.addEventListener('input', identificarPeloCpf);
  botaoJaAtivei?.addEventListener('click', () => {
    lembrarAtivacao(token, true);
    modo = 'abrir';
    mostrarModo();
    atualizarBotao();
    estado.textContent = 'Toque no botão e confirme com o Face ID ou a digital.';
  });
  botaoTrocar?.addEventListener('click', () => {
    modo = 'ativar';
    mostrarModo();
    estado.textContent = '';
  });

  let token = null;
  let maquina = { status: 'parado', trava: 0, erro: null };
  let intervalo;
  let mensagemErro = '';

  function atualizarToken() {
    const novoToken = lerTokenDoHash(window.location.hash);
    if (!novoToken) {
      token = null;
      opcoes = null;
      bloco.hidden = true;
      clearInterval(intervalo);
      clearInterval(renovacao);
      return;
    }
    const novaAtivacao = lerAtivacaoDoHash(window.location.hash);
    if (novoToken !== token || novaAtivacao !== ativacao) {
      token = novoToken;
      ativacao = novaAtivacao;
      opcoes = null;
      ultimoErro = null;
      identificado = null;
      aberturaFalhou = false;
      mostrarQuem('');
      prepararBiometria();
      maquina = { status: 'parado', trava: 0, erro: null };
      mensagemErro = '';
      botao.setAttribute('aria-disabled', 'false');
      botao.textContent = 'Abrir / fechar portão';
      estado.textContent = '';
      clearInterval(intervalo);
    }
    bloco.hidden = false;
  }

  function mostrarFalha() {
    const cartaoAnfitria = [...document.querySelectorAll('.contact-card')]
      .find((cartao) => cartao.querySelector('.contact-role')?.textContent.trim() === 'Anfitriã');
    const telefone = cartaoAnfitria?.querySelector('a.contact-phone');
    if (ERROS_PARA_TENTAR_DE_NOVO.has(ultimoErro)) {
      estado.textContent = mensagemErro;
      return;
    }
    estado.replaceChildren(document.createTextNode(`${mensagemErro} Fale com a anfitriã`));
    if (telefone) {
      const link = document.createElement('a');
      link.href = telefone.getAttribute('href');
      link.textContent = telefone.textContent;
      estado.append(document.createTextNode(': '), link);
    } else {
      estado.append(document.createTextNode('.'));
    }
  }

  function atualizarBotao(agora = Date.now()) {
    const restante = Math.max(0, Math.ceil((maquina.trava - agora) / 1000));
    if (maquina.status === 'enviando') {
      botao.setAttribute('aria-disabled', 'true');
      botao.textContent = 'Acionando…';
      return;
    }
    if (maquina.status === 'acionado' && restante > 0) {
      botao.setAttribute('aria-disabled', 'true');
      botao.textContent = `Portão acionado · ${restante} s`;
      return;
    }
    if (restante > 0) {
      botao.setAttribute('aria-disabled', 'true');
      botao.textContent = `Aguarde ${restante} s`;
      return;
    }
    botao.setAttribute('aria-disabled', 'false');
    botao.textContent = 'Abrir / fechar portão';
  }

  function mostrarEstadoAnterior(novoStatus) {
    if (novoStatus === 'enviando') {
      estado.textContent = 'Enviando o comando para abrir o portão.';
    } else if (novoStatus === 'acionado') {
      estado.textContent = 'Comando enviado ao portão.';
    } else if (novoStatus === 'erro') {
      mostrarFalha();
    } else if (novoStatus === 'parado') {
      estado.textContent = 'Pronto para acionar novamente.';
    }
  }

  function iniciarContagem() {
    const atualizar = () => {
      const anterior = maquina.status;
      maquina = proximoEstado(maquina, { tipo: 'tempo', agora: Date.now() });
      if (maquina.status !== anterior) mostrarEstadoAnterior(maquina.status);
      atualizarBotao();
      if (maquina.status !== 'enviando' && maquina.trava === 0) clearInterval(intervalo);
    };
    clearInterval(intervalo);
    intervalo = setInterval(atualizar, 250);
    atualizar();
  }

  botao.addEventListener('click', async () => {
    const agora = Date.now();
    const anterior = maquina.status;
    maquina = proximoEstado(maquina, { tipo: 'toque', agora });
    if (maquina.status !== 'enviando' || anterior === 'enviando') return;
    mensagemErro = '';
    mostrarEstadoAnterior(maquina.status);
    atualizarBotao(agora);
    iniciarContagem();

    // O desafio já está em mãos (pedido ao abrir a página e renovado sozinho): o Face ID
    // é chamado direto no toque, como o iPhone exige. Só busca outro se este venceu.
    if (opcoesVencidas(opcoes)) await carregarOpcoes({ silencioso: true });
    let resultado;
    if (!opcoes) {
      resultado = { ok: false, erro: 'falha_na_biometria' };
    } else {
      // O Face ID vem primeiro, direto no toque (o iPhone exige). A localização não precisa
      // do toque; quando já está permitida, começa junto para não atrasar a abertura.
      const adiantada = localPermitido ? obterLocal() : null;
      const assinatura = await assinarAbertura(opcoes);
      if (!assinatura.ok) {
        resultado = { ok: false, erro: assinatura.erro };
      } else {
        estado.textContent = 'Conferindo se você está perto do portão…';
        const posicao = await (adiantada ?? obterLocal());
        localPermitido = posicao.ok || (localPermitido && posicao.erro !== 'localizacao_negada');
        resultado = posicao.ok
          ? await pedirAbertura(token, globalThis.fetch, assinatura, posicao.local)
          : { ok: false, erro: posicao.erro };
      }
    }
    ultimoErro = resultado.ok ? null : resultado.erro;
    aberturaFalhou = !resultado.ok && ERROS_DE_BIOMETRIA.has(resultado.erro);
    mostrarModo();
    // Cada desafio serve para uma abertura: já deixa o próximo pronto.
    carregarOpcoes({ silencioso: true }).then(() => {
      if (resultado.erro === 'celular_nao_ativado') {
        lembrarAtivacao(token, false);
        modo = 'ativar';
        mostrarModo();
      }
    });
    const statusAntesResposta = maquina.status;
    const erro = mensagemErroPortao(resultado.erro);
    maquina = proximoEstado(maquina, {
      tipo: 'resposta',
      ok: resultado.ok,
      erro: resultado.ok ? null : resultado.erro,
    });
    // Falha que não chegou ao portão (Face ID cancelado, por exemplo): sem espera de 10 s.
    if (maquina.status === 'erro' && ERROS_PARA_TENTAR_DE_NOVO.has(resultado.erro)) {
      maquina = { ...maquina, trava: 0 };
    }
    if (maquina.status !== statusAntesResposta) {
      if (maquina.status === 'erro') mensagemErro = erro;
      mostrarEstadoAnterior(maquina.status);
    }
    atualizarBotao();
    iniciarContagem();
  });

  window.addEventListener('hashchange', atualizarToken);
  atualizarToken();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarInterfacePortao, { once: true });
  } else {
    iniciarInterfacePortao();
  }
}
