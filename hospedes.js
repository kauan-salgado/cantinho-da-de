// Base de hóspedes (página privada do anfitrião, hospedes.html).
// Pede a senha, busca em /api/cadastros { acao: "base" } e mostra uma pessoa por CPF,
// com o histórico de estadias. Nada fica guardado no navegador: fechou a aba, sumiu.

const ENDPOINT = '/api/cadastros';
const FUSO = 'America/Sao_Paulo';
const DDI_BRASIL = '55';

export const FILTROS = Object.freeze({
  todos: 'Todos',
  ofertas: 'Aceitam ofertas',
  retorno: 'Já voltaram',
  passou: 'Já foram embora',
});

export const ROTULO_DA_SITUACAO = Object.freeze({
  em_casa: 'Em casa agora',
  futura: 'Vai chegar',
  passou: 'Já passou',
});

const texto = (valor) => (typeof valor === 'string' ? valor : '');

function lerEstadia(estadia) {
  if (typeof estadia?.entrada !== 'string' || typeof estadia?.saida !== 'string') return null;
  return {
    reservaId: texto(estadia.reservaId),
    entrada: estadia.entrada,
    saida: estadia.saida,
    ocasiao: texto(estadia.ocasiao),
    pessoas: Number.isInteger(estadia.pessoas) ? estadia.pessoas : 0,
    responsavel: estadia.responsavel === true,
  };
}

function lerPessoa(pessoa) {
  const estadias = (Array.isArray(pessoa?.estadias) ? pessoa.estadias : []).map(lerEstadia).filter(Boolean);
  if (typeof pessoa?.cpf !== 'string' || typeof pessoa?.nome !== 'string' || estadias.length === 0) return null;
  return {
    cpf: pessoa.cpf,
    nome: pessoa.nome,
    whatsapp: texto(pessoa.whatsapp),
    email: texto(pessoa.email),
    aceitaOfertas: pessoa.aceitaOfertas === true,
    situacao: Object.hasOwn(ROTULO_DA_SITUACAO, pessoa.situacao) ? pessoa.situacao : 'passou',
    estadias,
  };
}

/** { ok: true, hospedes } ou { ok: false, erro }. */
export async function buscarBase(senha, fetchFn = globalThis.fetch) {
  try {
    const resposta = await fetchFn(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senha, acao: 'base' }),
    });
    if (resposta.status === 429) return { ok: false, erro: 'muitas_tentativas' };
    const dados = await resposta.json().catch(() => null);
    if (dados?.success === true && Array.isArray(dados.hospedes)) {
      return { ok: true, hospedes: dados.hospedes.map(lerPessoa).filter(Boolean) };
    }
    return { ok: false, erro: typeof dados?.error === 'string' ? dados.error : 'resposta_invalida' };
  } catch {
    return { ok: false, erro: 'falha_na_rede' };
  }
}

export function mensagemDeErro(codigo) {
  const mensagens = {
    senha_invalida: 'Senha incorreta.',
    muitas_tentativas: 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.',
    cadastro_indisponivel: 'A base de hóspedes está fora do ar no momento.',
    falha_no_cadastro: 'Não foi possível consultar a base agora. Tente de novo em instantes.',
    falha_na_rede: 'Sem conexão. Confira a internet e tente de novo.',
  };
  return mensagens[codigo] ?? 'Não foi possível carregar a base agora.';
}

export function formatarCpf(cpf) {
  return /^\d{11}$/.test(cpf) ? `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}` : cpf;
}

export function formatarTelefone(numero) {
  const d = texto(numero).replace(/\D/g, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}

const formatoDoDia = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric' });

/** "17/12/2026 a 21/12/2026", no fuso de Brasília. */
export function periodoDaEstadia(estadia) {
  const entrada = new Date(estadia.entrada);
  const saida = new Date(estadia.saida);
  if (Number.isNaN(entrada.getTime()) || Number.isNaN(saida.getTime())) return '';
  const [de, ate] = [formatoDoDia.format(entrada), formatoDoDia.format(saida)];
  return de === ate ? de : `${de} a ${ate}`;
}

const semAcento = (valor) => valor.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Filtra por texto (nome, CPF, telefone, e-mail, ocasião) e por um dos FILTROS. */
export function filtrarBase(hospedes, { busca = '', filtro = 'todos' } = {}) {
  const termo = semAcento(busca.trim());
  const digitos = busca.replace(/\D/g, '');
  return hospedes.filter((p) => {
    if (filtro === 'ofertas' && !p.aceitaOfertas) return false;
    if (filtro === 'retorno' && p.estadias.length < 2) return false;
    if (filtro === 'passou' && p.situacao !== 'passou') return false;
    if (!termo) return true;
    const campos = [p.nome, p.email, ...p.estadias.map((e) => e.ocasiao)].map(semAcento);
    return campos.some((c) => c.includes(termo)) || (digitos.length >= 3 && (p.cpf.includes(digitos) || p.whatsapp.includes(digitos)));
  });
}

export function resumoDaBase(hospedes) {
  return {
    pessoas: hospedes.length,
    retorno: hospedes.filter((p) => p.estadias.length >= 2).length,
    ofertas: hospedes.filter((p) => p.aceitaOfertas).length,
    emCasa: hospedes.filter((p) => p.situacao === 'em_casa').length,
  };
}

/** Número pronto para o wa.me (com 55 na frente), ou '' se não há WhatsApp válido. */
export function numeroDoWhatsApp(whatsapp) {
  const d = texto(whatsapp).replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) return `${DDI_BRASIL}${d}`;
  return d.length >= 12 && d.length <= 13 ? d : '';
}

/**
 * Convite de retorno: só para quem ACEITOU receber ofertas e já foi embora (o Airbnb proíbe
 * oferecer reserva por fora durante a estadia). O texto abre no WhatsApp para o anfitrião
 * revisar e enviar; nada é enviado sozinho.
 */
export function podeConvidar(pessoa) {
  return pessoa.aceitaOfertas && pessoa.situacao === 'passou' && numeroDoWhatsApp(pessoa.whatsapp) !== '';
}

export function mensagemDeRetorno(pessoa) {
  const primeiroNome = pessoa.nome.trim().split(/\s+/)[0] ?? '';
  return (
    `Oi, ${primeiroNome}! Aqui é do Cantinho da Dê. 🏡 Foi muito bom receber vocês. ` +
    'Quando quiserem voltar, é só me chamar por aqui que eu vejo as datas pra vocês.'
  );
}

export function linkDoWhatsApp(pessoa, { comConvite = false } = {}) {
  const numero = numeroDoWhatsApp(pessoa.whatsapp);
  if (!numero) return '';
  const base = `https://wa.me/${numero}`;
  return comConvite && podeConvidar(pessoa) ? `${base}?text=${encodeURIComponent(mensagemDeRetorno(pessoa))}` : base;
}

const celulaCsv = (valor) => {
  const bruto = String(valor ?? '');
  // Planilha não pode interpretar texto digitado por hóspede como fórmula.
  const seguro = /^[=+\-@\t\r]/.test(bruto) ? `'${bruto}` : bruto;
  return `"${seguro.replace(/"/g, '""')}"`;
};

/** CSV (separado por ponto e vírgula, como o Excel em português espera). */
export function paraCsv(hospedes) {
  const cabecalho = ['Nome', 'CPF', 'WhatsApp', 'E-mail', 'Aceita ofertas', 'Estadias', 'Última estadia', 'Ocasião', 'Situação'];
  const linhas = hospedes.map((p) => [
    p.nome,
    formatarCpf(p.cpf),
    formatarTelefone(p.whatsapp),
    p.email,
    p.aceitaOfertas ? 'sim' : 'não',
    p.estadias.length,
    periodoDaEstadia(p.estadias[0]),
    p.estadias[0].ocasiao,
    ROTULO_DA_SITUACAO[p.situacao],
  ]);
  return [cabecalho, ...linhas].map((linha) => linha.map(celulaCsv).join(';')).join('\r\n');
}

// ── Página ───────────────────────────────────────────────────────────────────────

function criar(tag, classe, conteudo) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (conteudo !== undefined) elemento.textContent = conteudo;
  return elemento;
}

function criarDado(rotulo, valor) {
  const grupo = criar('div');
  grupo.append(criar('dt', '', rotulo), criar('dd', '', valor || '—'));
  return grupo;
}

function criarCartao(pessoa) {
  const item = criar('li', 'area-pessoa');

  const quem = criar('div');
  const etiquetas = criar('ul', 'area-etiquetas');
  const classeDaSituacao = { em_casa: 'tinta', futura: 'ouro', passou: '' }[pessoa.situacao];
  etiquetas.append(criar('li', `area-etiqueta ${classeDaSituacao}`.trim(), ROTULO_DA_SITUACAO[pessoa.situacao]));
  if (pessoa.estadias.length >= 2) etiquetas.append(criar('li', 'area-etiqueta ouro', `${pessoa.estadias.length} estadias`));
  if (pessoa.aceitaOfertas) etiquetas.append(criar('li', 'area-etiqueta verde', 'Aceita ofertas'));
  quem.append(
    criar('h3', 'area-pessoa-nome', pessoa.nome),
    criar('p', 'area-pessoa-cpf', `CPF ${formatarCpf(pessoa.cpf)}`),
    etiquetas,
  );

  const dados = criar('dl', 'area-dados');
  const contato = [formatarTelefone(pessoa.whatsapp), pessoa.email].filter(Boolean).join(' · ');
  const historico = pessoa.estadias
    .map((e) => [periodoDaEstadia(e), e.ocasiao].filter(Boolean).join(' · '))
    .join('\n');
  const ultima = pessoa.estadias[0];
  dados.append(
    criarDado('Contato', contato),
    criarDado(pessoa.estadias.length > 1 ? 'Estadias' : 'Estadia', historico),
    criarDado('Grupo', `${ultima.pessoas} ${ultima.pessoas === 1 ? 'pessoa' : 'pessoas'}${ultima.responsavel ? ' · responsável' : ''}`),
  );
  dados.querySelectorAll('dd')[1].style.whiteSpace = 'pre-line';

  const acoes = criar('div', 'area-acoes');
  const conversa = linkDoWhatsApp(pessoa);
  if (conversa) {
    const convidar = podeConvidar(pessoa);
    const botao = criar('a', `area-botao pequeno${convidar ? '' : ' contorno'}`, convidar ? 'Convidar a voltar' : 'WhatsApp');
    botao.href = linkDoWhatsApp(pessoa, { comConvite: convidar });
    botao.target = '_blank';
    botao.rel = 'noopener noreferrer';
    acoes.append(botao);
  }

  item.append(quem, dados, acoes);
  return item;
}

function iniciarPagina() {
  const formulario = document.querySelector('#base-form');
  const campoSenha = document.querySelector('#base-senha');
  const botaoEntrar = document.querySelector('#base-entrar');
  const status = document.querySelector('#base-status');
  const acesso = document.querySelector('#base-acesso');
  const painel = document.querySelector('#base-painel');
  const fatos = document.querySelector('#base-fatos');
  const campoBusca = document.querySelector('#base-busca');
  const filtros = document.querySelector('#base-filtros');
  const lista = document.querySelector('#base-lista');
  const contagem = document.querySelector('#base-contagem');
  const botaoCsv = document.querySelector('#base-csv');
  if (!formulario || !campoSenha || !lista) return;

  let hospedes = [];
  let filtro = 'todos';
  let carregando = false;

  function desenharFatos() {
    const resumo = resumoDaBase(hospedes);
    const numeros = [
      [resumo.pessoas, 'Pessoas na base'],
      [resumo.retorno, 'Já voltaram'],
      [resumo.ofertas, 'Aceitam ofertas'],
      [resumo.emCasa, 'Em casa agora'],
    ];
    fatos.replaceChildren(
      ...numeros.map(([numero, rotulo]) => {
        const item = criar('li');
        item.append(criar('b', '', String(numero)), criar('span', '', rotulo));
        return item;
      }),
    );
    fatos.hidden = false;
  }

  function visiveis() {
    return filtrarBase(hospedes, { busca: campoBusca.value, filtro });
  }

  function desenharLista() {
    const mostrados = visiveis();
    lista.replaceChildren(...mostrados.map(criarCartao));
    contagem.textContent =
      mostrados.length === 0
        ? 'Ninguém com esse filtro.'
        : `${mostrados.length} ${mostrados.length === 1 ? 'pessoa' : 'pessoas'}`;
    botaoCsv.setAttribute('aria-disabled', mostrados.length === 0 ? 'true' : 'false');
  }

  filtros.replaceChildren(
    ...Object.entries(FILTROS).map(([chave, rotulo]) => {
      const chip = criar('button', 'area-chip', rotulo);
      chip.type = 'button';
      chip.setAttribute('aria-pressed', chave === filtro ? 'true' : 'false');
      chip.addEventListener('click', () => {
        filtro = chave;
        for (const outro of filtros.children) outro.setAttribute('aria-pressed', outro === chip ? 'true' : 'false');
        desenharLista();
      });
      return chip;
    }),
  );
  campoBusca.addEventListener('input', desenharLista);

  botaoCsv.addEventListener('click', () => {
    const mostrados = visiveis();
    if (mostrados.length === 0) return;
    // ﻿: o Excel só lê os acentos certos com essa marca no começo.
    const arquivo = new Blob([`﻿${paraCsv(mostrados)}`], { type: 'text/csv;charset=utf-8' });
    const link = criar('a');
    link.href = URL.createObjectURL(arquivo);
    link.download = 'hospedes-cantinho-da-de.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  });

  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    if (carregando) return;
    carregando = true;
    botaoEntrar.setAttribute('aria-disabled', 'true');
    botaoEntrar.textContent = 'Carregando…';
    status.textContent = '';

    const resultado = await buscarBase(campoSenha.value);
    campoSenha.value = '';
    carregando = false;
    botaoEntrar.setAttribute('aria-disabled', 'false');
    botaoEntrar.textContent = 'Abrir a base';

    if (!resultado.ok) {
      status.textContent = mensagemDeErro(resultado.erro);
      return;
    }
    hospedes = resultado.hospedes;
    acesso.hidden = true;
    painel.hidden = false;
    desenharFatos();
    desenharLista();
    if (hospedes.length === 0) contagem.textContent = 'Ainda não há ninguém: a base se forma com os pré-check-ins.';
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarPagina, { once: true });
  else iniciarPagina();
}
