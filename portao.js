import {
  assinarAbertura,
  ativarCelular,
  celularJaAtivado,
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
/** Falhas que se resolvem tocando de novo: não mandam a pessoa ligar para a anfitriã. */
const ERROS_PARA_TENTAR_DE_NOVO = new Set(['biometria_cancelada', 'desafio_invalido', 'celular_nao_ativado']);
const INTERVALO_DE_RENOVACAO_MS = 60_000;
const ERRO_RESPOSTA_INVALIDA = 'resposta_invalida';
const ERRO_REDE = 'falha_na_rede';

export function mensagemErroPortao(codigo) {
  if (codigo === 'fora_do_periodo') {
    return 'Este link só funciona durante a estadia, das 14h do dia do check-in até as 11h do dia do check-out.';
  }
  if (codigo === 'muitas_tentativas') {
    return 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.';
  }
  if (ERROS_DE_BIOMETRIA.has(codigo)) return mensagemErroBiometria(codigo);
  return 'Não foi possível abrir o portão agora.';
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

/** `biometria` é { desafio, passkey } vindo de assinarAbertura; sem ela o servidor recusa. */
export async function pedirAbertura(token, fetchFn = globalThis.fetch, biometria = null) {
  try {
    const resposta = await fetchFn(ENDPOINT_PORTAO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        biometria ? { token, desafio: biometria.desafio, passkey: biometria.passkey } : { token },
      ),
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
  const campoQuem = document.querySelector('#portao-quem');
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

  const conviteValido = () => Boolean(ativacao && opcoes?.convite?.valido);

  function preencherPessoas() {
    if (!campoQuem) return;
    const escolhida = campoQuem.value;
    campoQuem.replaceChildren(
      ...(opcoes?.pessoas ?? []).map((pessoa) => {
        const item = document.createElement('option');
        item.value = String(pessoa.ordem);
        item.textContent = pessoa.ativado ? `${pessoa.nome} (já ativado)` : pessoa.nome;
        item.disabled = pessoa.ativado === true;
        return item;
      }),
    );
    if ([...campoQuem.options].some((o) => o.value === escolhida && !o.disabled)) campoQuem.value = escolhida;
    else campoQuem.value = [...campoQuem.options].find((o) => !o.disabled)?.value ?? '';
  }

  // Decide o que aparece: o botão de abrir ou o painel de ativar este celular.
  function mostrarModo() {
    if (!painel) return;
    const ativar = modo === 'ativar';
    painel.hidden = !ativar;
    botao.hidden = ativar;
    if (botaoTrocar) botaoTrocar.hidden = ativar || !opcoes;
    if (!ativar) return;

    const temCredencial = (opcoes?.credenciais.length ?? 0) > 0;
    const temQuemAtivar = (opcoes?.pessoas ?? []).some((p) => !p.ativado);
    if (botaoJaAtivei) botaoJaAtivei.hidden = !temCredencial;
    if (conviteValido()) {
      painelCampos.hidden = true;
      painelTexto.textContent =
        `Convite da anfitriã para ${opcoes.convite.nome}. O portão abre com o Face ID ou a digital ` +
        'deste celular: ative uma vez e pronto.';
      botaoAtivar.setAttribute('aria-disabled', 'false');
      return;
    }
    preencherPessoas();
    painelCampos.hidden = !temQuemAtivar;
    botaoAtivar.setAttribute('aria-disabled', temQuemAtivar ? 'false' : 'true');
    if (ativacao) {
      painelTexto.textContent = 'Este convite não vale mais. Peça um novo link à anfitriã.';
    } else if ((opcoes?.pessoas ?? []).length === 0) {
      painelTexto.textContent =
        'Por segurança, o portão abre com o Face ID ou a digital do celular de cada hóspede. ' +
        'Primeiro faça o pré-check-in pelo link que a anfitriã enviou; depois volte aqui para ativar.';
    } else if (!temQuemAtivar) {
      painelTexto.textContent =
        'Todos os hóspedes desta reserva já ativaram um celular. Para trocar de aparelho, peça à anfitriã para liberar.';
    } else {
      painelTexto.textContent =
        'Por segurança, o portão abre com o Face ID ou a digital do seu celular. ' +
        'Ative uma vez neste aparelho: escolha seu nome e confirme o CPF do pré-check-in.';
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
      const ordem = Number(campoQuem.value);
      const cpf = campoCpf.value.replace(/\D/g, '');
      if (!Number.isInteger(ordem) || ordem < 1) {
        estado.textContent = 'Escolha o seu nome na lista.';
        campoQuem.focus();
        return;
      }
      if (cpf.length !== 11) {
        estado.textContent = 'Digite os 11 números do seu CPF.';
        campoCpf.focus();
        return;
      }
      quem = { ordem, cpf };
      nome = opcoes.pessoas.find((p) => p.ordem === ordem)?.nome ?? '';
    }

    ativando = true;
    botaoAtivar.setAttribute('aria-disabled', 'true');
    botaoAtivar.textContent = 'Ativando…';
    estado.textContent = 'Confirme com o Face ID ou a digital quando o celular pedir.';
    const resultado = await ativarCelular({ token, opcoes, quem, nome });
    ativando = false;
    botaoAtivar.textContent = 'Ativar Face ID neste celular';

    await carregarOpcoes({ silencioso: true });
    if (resultado.ok) {
      lembrarAtivacao(token, true);
      campoCpf.value = '';
      modo = 'abrir';
      mostrarModo();
      atualizarBotao();
      estado.textContent = 'Celular ativado. Para abrir, toque no botão e confirme com o Face ID ou a digital.';
      return;
    }
    mostrarModo();
    estado.textContent = mensagemErroBiometria(resultado.erro);
  }

  botaoAtivar?.addEventListener('click', ativarEsteCelular);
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
      const assinatura = await assinarAbertura(opcoes);
      resultado = assinatura.ok
        ? await pedirAbertura(token, globalThis.fetch, assinatura)
        : { ok: false, erro: assinatura.erro };
    }
    ultimoErro = resultado.ok ? null : resultado.erro;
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
