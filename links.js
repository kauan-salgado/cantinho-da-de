const ENDPOINT_LINKS = '/api/links-do-portao';

export async function buscarLinks(senha, fetchFn = globalThis.fetch) {
  try {
    const resposta = await fetchFn(ENDPOINT_LINKS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senha }),
    });
    if (resposta.status === 429) {
      return { ok: false, erro: 'muitas_tentativas' };
    }

    let dados;
    try {
      dados = await resposta.json();
    } catch {
      return { ok: false, erro: 'resposta_invalida' };
    }

    if (dados?.success === true && Array.isArray(dados.data?.reservas)) {
      const formatoValido = dados.data.reservas.every((reserva) => (
        typeof reserva?.entrada === 'string'
        && typeof reserva?.saida === 'string'
        && typeof reserva?.link === 'string'
        && ['reserva', 'bloqueio'].includes(reserva?.tipo)
      ));
      if (!formatoValido) return { ok: false, erro: 'resposta_invalida' };
      const reservas = [...dados.data.reservas].sort((a, b) => a.entrada.localeCompare(b.entrada));
      return { ok: true, reservas };
    }
    if (dados?.success === false && typeof dados.error === 'string') {
      return { ok: false, erro: dados.error };
    }
    return { ok: false, erro: 'resposta_invalida' };
  } catch {
    return { ok: false, erro: 'falha_na_rede' };
  }
}

export function formatarPeriodo(entrada, saida) {
  const diaDaSemana = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const formatarData = (valor) => {
    const partes = typeof valor === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
    if (!partes) throw new RangeError('Data deve estar no formato AAAA-MM-DD.');
    const [, anoTexto, mesTexto, diaTexto] = partes;
    const ano = Number(anoTexto);
    const mes = Number(mesTexto);
    const dia = Number(diaTexto);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    if (
      ano < 1000
      || data.getUTCFullYear() !== ano
      || data.getUTCMonth() !== mes - 1
      || data.getUTCDate() !== dia
    ) {
      throw new RangeError('Data inválida.');
    }
    return `${diaDaSemana[data.getUTCDay()]}, ${diaTexto}/${mesTexto}`;
  };
  return `${formatarData(entrada)} → ${formatarData(saida)}`;
}

export function mensagemDeErro(codigo) {
  const mensagens = {
    senha_invalida: 'Senha incorreta.',
    muitas_tentativas: 'Muitas tentativas. Aguarde um minuto.',
    falha_no_calendario: 'Não consegui ler o calendário do Airbnb agora.',
    configuracao_ausente: 'A página ainda não foi configurada no Netlify.',
  };
  return mensagens[codigo] ?? 'Não foi possível carregar os links.';
}

const ENDPOINT_CADASTROS = '/api/cadastros';
const FUSO = 'America/Sao_Paulo';
export const AVISO_CADASTROS_INDISPONIVEIS = 'Cadastros indisponíveis no momento';

async function chamarCadastros(corpo, fetchFn) {
  try {
    const resposta = await fetchFn(ENDPOINT_CADASTROS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    if (resposta.status === 429) return { ok: false, erro: 'muitas_tentativas' };

    let dados;
    try {
      dados = await resposta.json();
    } catch {
      return { ok: false, erro: 'resposta_invalida' };
    }
    if (dados?.success === true) return { ok: true, dados: dados.data ?? dados };
    if (dados?.success === false && typeof dados.error === 'string') {
      return typeof dados.campo === 'string'
        ? { ok: false, erro: dados.error, campo: dados.campo }
        : { ok: false, erro: dados.error };
    }
    return { ok: false, erro: 'resposta_invalida' };
  } catch {
    return { ok: false, erro: 'falha_na_rede' };
  }
}

const textoOuVazio = (valor) => (typeof valor === 'string' ? valor : '');

function lerPessoa(pessoa) {
  return {
    nome: pessoa.nome,
    cpf: textoOuVazio(pessoa.cpf),
    responsavel: pessoa.responsavel === true,
    whatsapp: textoOuVazio(pessoa.whatsapp),
    email: textoOuVazio(pessoa.email),
    aceitaOfertas: pessoa.aceitaOfertas === true,
  };
}

/** Cadastros de pré-check-in (mesma senha da página). Nunca lança: devolve { ok, ... }. */
export async function buscarCadastros(senha, fetchFn = globalThis.fetch) {
  const resultado = await chamarCadastros({ senha, acao: 'listar' }, fetchFn);
  if (!resultado.ok) return resultado;
  const lista = resultado.dados.reservas;
  const formatoValido = Array.isArray(lista) && lista.every((cadastro) => (
    typeof cadastro?.reservaId === 'string'
    && Array.isArray(cadastro.pessoas)
    && cadastro.pessoas.every((pessoa) => typeof pessoa?.nome === 'string')
  ));
  if (!formatoValido) return { ok: false, erro: 'resposta_invalida' };
  const cadastros = lista.map((cadastro) => ({
    reservaId: cadastro.reservaId,
    entrada: textoOuVazio(cadastro.entrada),
    saida: textoOuVazio(cadastro.saida),
    chegada: textoOuVazio(cadastro.chegada),
    placa: textoOuVazio(cadastro.placa),
    ocasiao: textoOuVazio(cadastro.ocasiao),
    enviadoEm: textoOuVazio(cadastro.enviadoEm),
    pessoas: cadastro.pessoas.map(lerPessoa),
  }));
  return {
    ok: true,
    cadastros,
    aparelhos: lerAparelhos(resultado.dados.aparelhos),
    ajustes: lerAjustes(resultado.dados.ajustes),
  };
}

// ── Ajuste por reserva: horário de check-in, de check-out e limite de pessoas ──

export const CHECKIN_PADRAO = '14:00';
export const CHECKOUT_PADRAO = '11:00';
export const LIMITE_PADRAO = 6;
export const LIMITE_MAXIMO = 30;
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const horaOuNada = (valor) => (typeof valor === 'string' && RE_HORA.test(valor) ? valor : null);
const limiteOuNada = (valor) =>
  (Number.isInteger(valor) && valor >= 1 && valor <= LIMITE_MAXIMO ? valor : null);

function lerUmAjuste(a) {
  return {
    reservaId: a.reservaId,
    checkin: horaOuNada(a.checkin),
    checkout: horaOuNada(a.checkout),
    limitePessoas: limiteOuNada(a.limitePessoas),
  };
}

function lerAjustes(lista) {
  if (!Array.isArray(lista)) return [];
  return lista.filter((a) => typeof a?.reservaId === 'string').map(lerUmAjuste);
}

/** O que vale para a reserva: o ajuste salvo, ou o padrão em cada campo sem ajuste. */
export function valoresDaReserva(ajustes, reservaId) {
  const ajuste = (ajustes ?? []).find((a) => a.reservaId === reservaId);
  return {
    checkin: ajuste?.checkin ?? CHECKIN_PADRAO,
    checkout: ajuste?.checkout ?? CHECKOUT_PADRAO,
    limitePessoas: ajuste?.limitePessoas ?? LIMITE_PADRAO,
  };
}

/** "14:00" → "14h"; "10:30" → "10h30". */
export function horaCurta(hora) {
  const partes = RE_HORA.test(textoOuVazio(hora)) ? hora.split(':') : null;
  if (!partes) return '';
  return `${Number(partes[0])}h${partes[1] === '00' ? '' : partes[1]}`;
}

/** Linha de horários da reserva; o limite só aparece quando foge do padrão. */
export function textoDosHorarios({ checkin, checkout, limitePessoas }) {
  const horarios = `Check-in às ${horaCurta(checkin)} · Check-out às ${horaCurta(checkout)}`;
  return limitePessoas === LIMITE_PADRAO ? horarios : `${horarios} · até ${limitePessoas} pessoas`;
}

/** Campos do formulário → pedido: o que está no padrão vai vazio (volta a seguir o padrão). */
export function montarAjuste({ checkin, checkout, limitePessoas }) {
  const limite = Number(limitePessoas);
  return {
    checkin: checkin === CHECKIN_PADRAO ? '' : checkin,
    checkout: checkout === CHECKOUT_PADRAO ? '' : checkout,
    limitePessoas: limitePessoas === '' || limite === LIMITE_PADRAO ? '' : limite,
  };
}

/** Salva o ajuste. O link do hóspede não muda. Nunca lança: devolve { ok, ... }. */
export async function salvarAjuste(senha, reservaId, campos, fetchFn = globalThis.fetch) {
  const pedido = { senha, acao: 'ajustar', reservaId, ...montarAjuste(campos) };
  const resultado = await chamarCadastros(pedido, fetchFn);
  if (!resultado.ok) return resultado;
  return { ok: true, ajuste: lerUmAjuste({ ...resultado.dados.ajuste, reservaId }) };
}

export function mensagemDeErroDoAjuste(codigo, campo) {
  if (codigo === 'dados_invalidos') {
    const porCampo = {
      checkin: 'Confira o horário do check-in.',
      checkout: 'Confira o horário do check-out: ele precisa ficar depois do check-in.',
      limitePessoas: `O limite de pessoas vai de 1 a ${LIMITE_MAXIMO}.`,
    };
    return porCampo[campo] ?? 'Confira os campos do ajuste.';
  }
  const mensagens = {
    senha_invalida: 'Senha incorreta. Digite a senha de novo.',
    muitas_tentativas: 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.',
    cadastro_indisponivel: 'O banco está indisponível no momento.',
  };
  return mensagens[codigo] ?? 'Não foi possível salvar o ajuste agora.';
}

// ── Face ID do portão: celulares ativados ──

function lerAparelhos(lista) {
  if (!Array.isArray(lista)) return [];
  return lista
    .filter((a) => typeof a?.id === 'string' && typeof a?.reservaId === 'string')
    .map((a) => ({
      id: a.id,
      reservaId: a.reservaId,
      nome: textoOuVazio(a.nome),
      tipo: a.tipo === 'convidado' ? 'convidado' : 'hospede',
      ativadoEm: textoOuVazio(a.ativadoEm),
      ultimoUso: textoOuVazio(a.ultimoUso),
    }));
}

export const aparelhosDaReserva = (aparelhos, reservaId) =>
  (aparelhos ?? []).filter((aparelho) => aparelho.reservaId === reservaId);

const formatadorDeMomento = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function momentoCurto(iso) {
  const data = new Date(iso);
  return iso && !Number.isNaN(data.getTime()) ? formatadorDeMomento.format(data).replace(',', '') : '';
}

/** Linhas de detalhe de um celular ativado, para o anfitrião. */
export function detalhesDoAparelho(aparelho) {
  const linhas = [aparelho.tipo === 'convidado' ? 'Convidado por você (sem cadastro)' : 'Hóspede do cadastro'];
  const ativado = momentoCurto(aparelho.ativadoEm);
  if (ativado) linhas.push(`Ativado em ${ativado}`);
  const uso = momentoCurto(aparelho.ultimoUso);
  linhas.push(uso ? `Abriu o portão pela última vez em ${uso}` : 'Ainda não abriu o portão');
  return linhas;
}

/** Tira o celular da reserva: a pessoa precisa ativar de novo (no mesmo ou em outro aparelho). */
export async function removerAparelho(senha, aparelhoId, fetchFn = globalThis.fetch) {
  const resultado = await chamarCadastros({ senha, acao: 'remover-aparelho', aparelhoId }, fetchFn);
  return resultado.ok ? { ok: true } : resultado;
}

/** Link do portão + convite de uso único para ativar o Face ID de quem não tem cadastro. */
export async function pedirLinkDeAtivacao(senha, { reservaId, nome, linkDoPortao }, fetchFn = globalThis.fetch) {
  const resultado = await chamarCadastros({ senha, acao: 'link-ativacao', reservaId, nome }, fetchFn);
  if (!resultado.ok) return resultado;
  const ativacao = resultado.dados.ativacao;
  if (typeof ativacao !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ativacao)) {
    return { ok: false, erro: 'resposta_invalida' };
  }
  return { ok: true, link: `${linkDoPortao}&ativar=${ativacao}` };
}

export function mensagemDeErroDoAparelho(codigo) {
  const mensagens = {
    senha_invalida: 'Senha incorreta. Digite a senha de novo.',
    muitas_tentativas: 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.',
    pedido_malformado: 'Digite o nome de quem vai usar o link (pelo menos 2 letras).',
    cadastro_indisponivel: 'O banco está indisponível no momento.',
  };
  return mensagens[codigo] ?? 'Não foi possível concluir agora.';
}

/** Pedido de exclusão: apaga a reserva e as pessoas dela no banco. */
export async function apagarCadastro(senha, reservaId, fetchFn = globalThis.fetch) {
  const resultado = await chamarCadastros({ senha, acao: 'apagar', reservaId }, fetchFn);
  return resultado.ok ? { ok: true } : resultado;
}

/**
 * Casa cada reserva do calendário com o cadastro de mesmo `reservaId`.
 * `orfaos` são cadastros cuja reserva não está mais na lista (ainda podem ser apagados).
 */
export function casarCadastros(reservas, cadastros) {
  const porId = new Map(cadastros.map((cadastro) => [cadastro.reservaId, cadastro]));
  const idsListados = new Set(reservas.map((reserva) => reserva.reservaId).filter(Boolean));
  return {
    reservas: reservas.map((reserva) => ({ ...reserva, cadastro: porId.get(reserva.reservaId) ?? null })),
    orfaos: cadastros.filter((cadastro) => !idsListados.has(cadastro.reservaId)),
  };
}

export function situacaoDoCadastro(cadastro) {
  const total = cadastro?.pessoas?.length ?? 0;
  if (total === 0) return 'Sem cadastro';
  return total === 1 ? '1 pessoa cadastrada' : `${total} pessoas cadastradas`;
}

const responsavelPrimeiro = (pessoas) => [
  ...pessoas.filter((pessoa) => pessoa.responsavel),
  ...pessoas.filter((pessoa) => !pessoa.responsavel),
];

/** Um nome por linha, com o responsável em primeiro: pronto para colar para a portaria. */
export function nomesParaPortaria(cadastro) {
  return responsavelPrimeiro(cadastro?.pessoas ?? []).map((pessoa) => pessoa.nome).join('\n');
}

/** "12345678901" → "123.456.789-01"; qualquer outro formato volta como veio. */
export function formatarCpf(cpf) {
  const partes = /^(\d{3})(\d{3})(\d{3})(\d{2})$/.exec(textoOuVazio(cpf));
  return partes ? `${partes[1]}.${partes[2]}.${partes[3]}-${partes[4]}` : textoOuVazio(cpf);
}

/** Linhas de detalhe de uma pessoa (CPF e, no responsável, o contato). */
export function detalhesDaPessoa(pessoa) {
  const cpf = pessoa.cpf ? [`CPF ${formatarCpf(pessoa.cpf)}`] : [];
  if (!pessoa.responsavel) return cpf;
  const contato = [
    'Responsável',
    pessoa.whatsapp && `WhatsApp ${pessoa.whatsapp}`,
    pessoa.email,
    pessoa.aceitaOfertas && 'aceita ofertas',
  ].filter(Boolean).join(' · ');
  return [...cpf, contato];
}

/** "Chegada 16:00 · Placa ABC1D23 · Aniversário" (só o que foi preenchido). */
export function detalhesDaChegada(cadastro) {
  return [
    cadastro?.chegada && `Chegada ${cadastro.chegada}`,
    cadastro?.placa && `${cadastro.placa.includes(',') ? 'Placas' : 'Placa'} ${cadastro.placa}`,
    cadastro?.ocasiao,
  ].filter(Boolean).join(' · ');
}

/** ISO → "AAAA-MM-DD" no horário de Brasília (para cadastros fora do calendário). */
export function diaEmSaoPaulo(iso) {
  const data = new Date(typeof iso === 'string' ? iso : NaN);
  if (Number.isNaN(data.getTime())) throw new RangeError('Data inválida.');
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(data);
  const p = Object.fromEntries(partes.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export function mensagemDeErroAoApagar(codigo) {
  const mensagens = {
    senha_invalida: 'Senha incorreta. Digite a senha de novo para apagar.',
    muitas_tentativas: 'Muitas tentativas. Aguarde um minuto.',
    cadastro_indisponivel: `${AVISO_CADASTROS_INDISPONIVEIS}.`,
  };
  return mensagens[codigo] ?? 'Não foi possível apagar o cadastro.';
}

const TEMPO_COPIADO_MS = 2000;
const TEMPO_CONFIRMACAO_MS = 6000;

function criarElemento(tag, classe, texto) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (texto !== undefined) elemento.textContent = texto;
  return elemento;
}

function iniciarPaginaLinks() {
  const formulario = document.querySelector('#links-form');
  const campoSenha = document.querySelector('#links-senha');
  const botaoEnviar = document.querySelector('#links-enviar');
  const status = document.querySelector('#links-status');
  const lista = document.querySelector('#links-lista');
  if (!formulario || !campoSenha || !botaoEnviar || !status || !lista) return;

  let carregando = false;
  // A senha fica só nesta variável (memória da aba), para listar e apagar cadastros.
  let senha = null;
  let reservas = [];
  let cadastros = null; // null = cadastros indisponíveis
  let aparelhos = [];
  let ajustes = [];
  const temporizadores = new WeakMap();

  function criarBotaoCopiar({ classe, rotulo, texto, falha }) {
    const copiar = criarElemento('button', classe, rotulo);
    copiar.type = 'button';
    copiar.addEventListener('click', async () => {
      if (copiar.getAttribute('aria-disabled') === 'true') return;
      copiar.setAttribute('aria-disabled', 'true');
      try {
        await navigator.clipboard.writeText(texto);
        copiar.textContent = 'Copiado';
        status.textContent = 'Copiado';
        clearTimeout(temporizadores.get(copiar));
        temporizadores.set(copiar, setTimeout(() => {
          copiar.textContent = rotulo;
          copiar.setAttribute('aria-disabled', 'false');
          status.textContent = '';
        }, TEMPO_COPIADO_MS));
      } catch {
        copiar.setAttribute('aria-disabled', 'false');
        status.textContent = falha;
      }
    });
    return copiar;
  }

  async function confirmarExclusao(botao, reservaId) {
    botao.setAttribute('aria-disabled', 'true');
    status.textContent = 'Apagando o cadastro…';
    const resultado = await apagarCadastro(senha, reservaId);
    if (!resultado.ok) {
      botao.setAttribute('aria-disabled', 'false');
      botao.removeAttribute('data-confirmando');
      botao.textContent = 'Apagar cadastro';
      status.textContent = mensagemDeErroAoApagar(resultado.erro);
      return;
    }
    cadastros = (cadastros ?? []).filter((cadastro) => cadastro.reservaId !== reservaId);
    desenhar();
    status.textContent = 'Cadastro apagado.';
  }

  function criarBotaoApagar(reservaId) {
    const apagar = criarElemento('button', 'cadastro-admin-apagar', 'Apagar cadastro');
    apagar.type = 'button';
    apagar.addEventListener('click', () => {
      if (apagar.getAttribute('aria-disabled') === 'true') return;
      clearTimeout(temporizadores.get(apagar));
      if (apagar.dataset.confirmando === 'true') {
        confirmarExclusao(apagar, reservaId);
        return;
      }
      apagar.dataset.confirmando = 'true';
      apagar.textContent = 'Toque de novo para apagar de vez';
      status.textContent = 'Apagar o cadastro desta reserva? Não dá para desfazer.';
      temporizadores.set(apagar, setTimeout(() => {
        apagar.removeAttribute('data-confirmando');
        apagar.textContent = 'Apagar cadastro';
        status.textContent = '';
      }, TEMPO_CONFIRMACAO_MS));
    });
    return apagar;
  }

  // Dois toques para confirmar, como no "Apagar cadastro".
  function criarBotaoLiberar(aparelho) {
    const rotulo = 'Liberar novo aparelho';
    const liberar = criarElemento('button', 'cadastro-admin-apagar', rotulo);
    liberar.type = 'button';
    liberar.addEventListener('click', async () => {
      if (liberar.getAttribute('aria-disabled') === 'true') return;
      clearTimeout(temporizadores.get(liberar));
      if (liberar.dataset.confirmando !== 'true') {
        liberar.dataset.confirmando = 'true';
        liberar.textContent = 'Toque de novo: este celular deixa de abrir';
        status.textContent = `Toque de novo para tirar o celular de ${aparelho.nome || 'quem ativou'}.`;
        temporizadores.set(liberar, setTimeout(() => {
          liberar.removeAttribute('data-confirmando');
          liberar.textContent = rotulo;
        }, TEMPO_CONFIRMACAO_MS));
        return;
      }
      liberar.setAttribute('aria-disabled', 'true');
      status.textContent = 'Removendo o celular…';
      const resultado = await removerAparelho(senha, aparelho.id);
      if (!resultado.ok) {
        liberar.setAttribute('aria-disabled', 'false');
        liberar.removeAttribute('data-confirmando');
        liberar.textContent = rotulo;
        status.textContent = mensagemDeErroDoAparelho(resultado.erro);
        return;
      }
      aparelhos = aparelhos.filter((a) => a.id !== aparelho.id);
      desenhar();
      status.textContent = 'Celular removido. A pessoa já pode ativar outro pelo link do portão.';
    });
    return liberar;
  }

  // Convite para quem não tem cadastro (família, bloqueio manual): nome + link de uso único.
  function criarConvite(reserva) {
    const convite = criarElemento('form', 'aparelhos-admin-convite');
    const idCampo = `convite-${reserva.reservaId}`;
    const rotulo = criarElemento('label', 'aparelhos-admin-rotulo', 'Ativar celular de quem não tem cadastro');
    rotulo.htmlFor = idCampo;
    const campo = criarElemento('input', 'aparelhos-admin-campo');
    campo.id = idCampo;
    campo.type = 'text';
    campo.maxLength = 80;
    campo.autocomplete = 'off';
    campo.placeholder = 'Nome (ex.: Tia Ana)';
    const gerar = criarElemento('button', 'cadastro-admin-botao', 'Gerar link de ativação');
    gerar.type = 'submit';
    const resultadoDoConvite = criarElemento('div', 'aparelhos-admin-resultado');

    convite.addEventListener('submit', async (evento) => {
      evento.preventDefault();
      if (gerar.getAttribute('aria-disabled') === 'true') return;
      const nome = campo.value.trim();
      if (nome.length < 2) {
        status.textContent = mensagemDeErroDoAparelho('pedido_malformado');
        campo.focus();
        return;
      }
      gerar.setAttribute('aria-disabled', 'true');
      status.textContent = 'Gerando o link…';
      const resultado = await pedirLinkDeAtivacao(senha, {
        reservaId: reserva.reservaId,
        nome,
        linkDoPortao: reserva.link,
      });
      gerar.setAttribute('aria-disabled', 'false');
      if (!resultado.ok) {
        status.textContent = mensagemDeErroDoAparelho(resultado.erro);
        return;
      }
      campo.value = '';
      resultadoDoConvite.replaceChildren(
        criarElemento('p', 'cadastro-admin-detalhes', `Link de ${nome}: ativa um celular só e vale por 7 dias.`),
        criarBotaoCopiar({
          classe: 'cadastro-admin-botao',
          rotulo: `Copiar link de ${nome}`,
          texto: resultado.link,
          falha: 'Não foi possível copiar o link.',
        }),
      );
      status.textContent = 'Link de ativação pronto. Copie e envie só para essa pessoa.';
    });
    convite.append(rotulo, campo, gerar, resultadoDoConvite);
    return convite;
  }

  // Bloco "Face ID do portão" de uma reserva: quem já ativou e o convite para quem não tem cadastro.
  function criarBlocoDosAparelhos(reserva) {
    const bloco = criarElemento('div', 'cadastro-admin aparelhos-admin');
    const ativados = aparelhosDaReserva(aparelhos, reserva.reservaId);
    const titulo = ativados.length === 0
      ? 'Face ID do portão: nenhum celular ativado'
      : `Face ID do portão: ${ativados.length} ${ativados.length === 1 ? 'celular ativado' : 'celulares ativados'}`;
    const situacao = criarElemento('p', 'cadastro-admin-situacao', titulo);
    situacao.dataset.situacao = ativados.length === 0 ? 'pendente' : 'feito';
    bloco.append(situacao);

    if (ativados.length > 0) {
      const listaDeAparelhos = criarElemento('ul', 'cadastro-admin-pessoas');
      listaDeAparelhos.append(...ativados.map((aparelho) => {
        const item = criarElemento('li', 'cadastro-admin-pessoa');
        item.append(
          criarElemento('span', 'cadastro-admin-nome', aparelho.nome || 'Sem nome'),
          ...detalhesDoAparelho(aparelho).map((linha) => criarElemento('span', 'cadastro-admin-dado', linha)),
          criarBotaoLiberar(aparelho),
        );
        return item;
      }));
      bloco.append(listaDeAparelhos);
    }
    bloco.append(criarConvite(reserva));
    return bloco;
  }

  function criarListaDePessoas(cadastro) {
    const pessoas = criarElemento('ul', 'cadastro-admin-pessoas');
    pessoas.append(...responsavelPrimeiro(cadastro.pessoas).map((pessoa) => {
      const item = criarElemento('li', 'cadastro-admin-pessoa');
      item.append(
        criarElemento('span', 'cadastro-admin-nome', pessoa.nome),
        ...detalhesDaPessoa(pessoa).map((linha) => criarElemento('span', 'cadastro-admin-dado', linha)),
      );
      return item;
    }));
    return pessoas;
  }

  // Bloco de cadastro de uma reserva: situação, pessoas e ações.
  function criarBlocoDoCadastro({ linkCadastro, cadastro }) {
    const bloco = criarElemento('div', 'cadastro-admin');
    const acoes = criarElemento('div', 'cadastro-admin-acoes');
    if (typeof linkCadastro === 'string' && linkCadastro) {
      acoes.append(criarBotaoCopiar({
        classe: 'cadastro-admin-botao',
        rotulo: 'Copiar link do cadastro',
        texto: linkCadastro,
        falha: 'Não foi possível copiar o link.',
      }));
    }

    if (cadastros === null) {
      bloco.append(criarElemento('p', 'cadastro-admin-situacao', AVISO_CADASTROS_INDISPONIVEIS));
    } else {
      const situacao = criarElemento('p', 'cadastro-admin-situacao', situacaoDoCadastro(cadastro));
      situacao.dataset.situacao = cadastro ? 'feito' : 'pendente';
      bloco.append(situacao);
    }

    if (cadastro) {
      const chegada = detalhesDaChegada(cadastro);
      if (chegada) bloco.append(criarElemento('p', 'cadastro-admin-detalhes', chegada));
      bloco.append(criarListaDePessoas(cadastro));
      acoes.append(
        criarBotaoCopiar({
          classe: 'cadastro-admin-botao',
          rotulo: 'Copiar nomes para a portaria',
          texto: nomesParaPortaria(cadastro),
          falha: 'Não foi possível copiar os nomes.',
        }),
        criarBotaoApagar(cadastro.reservaId),
      );
    }
    if (acoes.childElementCount > 0) bloco.append(acoes);
    return bloco;
  }

  // Campo com rótulo do formulário de ajuste.
  function criarCampoDoAjuste(id, rotulo, atributos) {
    const grupo = criarElemento('div', 'ajuste-admin-grupo');
    const etiqueta = criarElemento('label', 'aparelhos-admin-rotulo', rotulo);
    etiqueta.htmlFor = id;
    const campo = Object.assign(criarElemento('input', 'aparelhos-admin-campo'), { id, ...atributos });
    grupo.append(etiqueta, campo);
    return { grupo, campo };
  }

  // Bloco "Ajustar reserva": horário de check-in, de check-out e limite de pessoas.
  function criarBlocoDoAjuste(reserva) {
    const valores = valoresDaReserva(ajustes, reserva.reservaId);
    const bloco = criarElemento('form', 'cadastro-admin ajuste-admin');
    bloco.noValidate = true;
    const base = `ajuste-${reserva.reservaId}`;
    const checkin = criarCampoDoAjuste(`${base}-checkin`, 'Check-in', { type: 'time', value: valores.checkin, required: true });
    const checkout = criarCampoDoAjuste(`${base}-checkout`, 'Check-out', { type: 'time', value: valores.checkout, required: true });
    const pessoas = criarCampoDoAjuste(`${base}-pessoas`, 'Limite de pessoas', {
      type: 'number', min: '1', max: String(LIMITE_MAXIMO), step: '1', inputMode: 'numeric', value: String(valores.limitePessoas),
    });
    const campos = criarElemento('div', 'ajuste-admin-campos');
    campos.append(checkin.grupo, checkout.grupo, pessoas.grupo);
    const salvar = criarElemento('button', 'cadastro-admin-botao', 'Salvar ajuste');
    salvar.type = 'submit';

    bloco.addEventListener('submit', async (evento) => {
      evento.preventDefault();
      if (salvar.getAttribute('aria-disabled') === 'true') return;
      salvar.setAttribute('aria-disabled', 'true');
      status.textContent = 'Salvando o ajuste…';
      const resultado = await salvarAjuste(senha, reserva.reservaId, {
        checkin: checkin.campo.value,
        checkout: checkout.campo.value,
        limitePessoas: pessoas.campo.value.trim(),
      });
      if (!resultado.ok) {
        salvar.setAttribute('aria-disabled', 'false');
        status.textContent = mensagemDeErroDoAjuste(resultado.erro, resultado.campo);
        return;
      }
      ajustes = [...ajustes.filter((a) => a.reservaId !== reserva.reservaId), resultado.ajuste];
      desenhar();
      status.textContent = `Ajuste salvo: ${textoDosHorarios(valoresDaReserva(ajustes, reserva.reservaId))}. Os links continuam os mesmos.`;
    });
    bloco.append(
      criarElemento('p', 'cadastro-admin-situacao', 'Ajustar reserva'),
      criarElemento('p', 'cadastro-admin-detalhes', 'Vale para o portão, o Face ID e o cadastro. O link não muda.'),
      campos,
      salvar,
    );
    return bloco;
  }

  function criarItem(reserva) {
    const item = criarElemento('li', 'links-item');
    const periodo = criarElemento('h2', 'links-periodo', formatarPeriodo(reserva.entrada, reserva.saida));
    const horarios = criarElemento('p', 'links-horarios', textoDosHorarios(valoresDaReserva(ajustes, reserva.reservaId)));
    const tipo = criarElemento('span', 'links-tipo', reserva.tipo === 'bloqueio' ? 'Bloqueio manual' : 'Reserva');
    const copiar = criarBotaoCopiar({
      classe: 'links-copy',
      rotulo: 'Copiar link',
      texto: reserva.link,
      falha: 'Não foi possível copiar o link.',
    });
    item.append(periodo, horarios, tipo, copiar, criarBlocoDoCadastro(reserva));
    // Sem o banco não há como conferir a biometria: o bloco só aparece com ele no ar.
    if (cadastros !== null && typeof reserva.reservaId === 'string') {
      item.append(criarBlocoDoAjuste(reserva), criarBlocoDosAparelhos(reserva));
    }
    return item;
  }

  // Cadastro cuja reserva saiu do calendário: aparece para poder ser apagado.
  function criarItemOrfao(cadastro) {
    const item = criarElemento('li', 'links-item');
    let titulo = 'Cadastro sem reserva';
    try {
      titulo = formatarPeriodo(diaEmSaoPaulo(cadastro.entrada), diaEmSaoPaulo(cadastro.saida));
    } catch {
      // datas ausentes ou inválidas: fica o título genérico
    }
    item.append(
      criarElemento('h2', 'links-periodo', titulo),
      criarElemento('span', 'links-tipo', 'Fora do calendário'),
      criarBlocoDoCadastro({ cadastro }),
    );
    return item;
  }

  function desenhar() {
    const casados = casarCadastros(reservas, cadastros ?? []);
    lista.replaceChildren(...casados.reservas.map(criarItem), ...casados.orfaos.map(criarItemOrfao));
  }

  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    if (carregando) return;
    carregando = true;
    lista.replaceChildren();
    botaoEnviar.setAttribute('aria-disabled', 'true');
    botaoEnviar.textContent = 'Carregando…';
    status.textContent = 'Carregando links…';

    const senhaDigitada = campoSenha.value;
    const [resultado, resultadoCadastros] = await Promise.all([
      buscarLinks(senhaDigitada),
      buscarCadastros(senhaDigitada),
    ]);
    campoSenha.value = '';
    carregando = false;
    botaoEnviar.setAttribute('aria-disabled', 'false');
    botaoEnviar.textContent = 'Ver links';

    if (!resultado.ok) {
      senha = null;
      status.textContent = mensagemDeErro(resultado.erro);
      return;
    }
    senha = senhaDigitada;
    reservas = resultado.reservas;
    cadastros = resultadoCadastros.ok ? resultadoCadastros.cadastros : null;
    aparelhos = resultadoCadastros.ok ? resultadoCadastros.aparelhos : [];
    ajustes = resultadoCadastros.ok ? resultadoCadastros.ajustes : [];
    const aviso = cadastros === null ? ` ${AVISO_CADASTROS_INDISPONIVEIS}.` : '';

    if (reservas.length === 0 && (cadastros ?? []).length === 0) {
      status.textContent = `Nenhuma reserva futura no calendário.${aviso}`;
      return;
    }
    desenhar();
    status.textContent = `Links carregados.${aviso}`;
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarPaginaLinks, { once: true });
  } else {
    iniciarPaginaLinks();
  }
}
