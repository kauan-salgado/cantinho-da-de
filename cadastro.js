// Pré-check-in do hóspede (cadastro.html). O link chega como
// /cadastro.html#reserva=<tokenCadastro>; o token fica só na memória da página.
// A primeira metade são funções puras (testadas em Node); a parte que toca o DOM
// fica no fim e só roda quando existe `document`.

const ENDPOINT_PRE_CHECKIN = '/api/pre-checkin';
const ERRO_RESPOSTA_INVALIDA = 'resposta_invalida';
const ERRO_REDE = 'falha_na_rede';
const FUSO = 'America/Sao_Paulo';
const DIAS_DA_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export const MAXIMO_PESSOAS = 6;
/** Teto do limite que o anfitrião pode dar a uma reserva (igual a lib/ajustes.mjs). */
export const LIMITE_MAXIMO = 30;

/** O limite desta reserva, como veio do servidor; qualquer coisa estranha vira o padrão. */
export function lerLimite(valor) {
  return Number.isInteger(valor) && valor >= 1 && valor <= LIMITE_MAXIMO ? valor : MAXIMO_PESSOAS;
}

export const mensagemDoLimite = (limite) =>
  `O cadastro aceita até ${limite} ${limite === 1 ? 'pessoa' : 'pessoas'}, contando o responsável.`;

/** Texto sob o título "Quem vai...": o limite desta reserva. */
export const textoDoLimite = (limite) =>
  (limite === 1 ? 'Só 1 pessoa: você.' : `Até ${limite} pessoas, contando você.`);

/** Acima das 6 camas, a lista é de quem vai estar na casa, não só de quem dorme. */
export const tituloDasPessoas = (limite) =>
  (limite > MAXIMO_PESSOAS ? 'Quem vai estar na casa' : 'Quem vai dormir');
export const NOME_MINIMO = 5;
export const NOME_MAXIMO = 80;
export const EMAIL_MAXIMO = 120;
export const PLACA_MAXIMO = 10; // por placa
export const MAXIMO_CARROS = 4;

/** "abc-1234, xyz9k88" → ["ABC1234", "XYZ9K88"]: mesma leitura do servidor. */
export function lerPlacas(texto) {
  if (typeof texto !== 'string') return [];
  return texto
    .split(/[,;/\n]+/)
    .map((p) => p.replace(/[\s-]/g, '').toUpperCase())
    .filter((p) => p !== '');
}

function placasValidas(texto) {
  const placas = lerPlacas(texto);
  return placas.length <= MAXIMO_CARROS
    && placas.every((p) => p.length <= PLACA_MAXIMO && /^[\p{L}\p{N}]+$/u.test(p));
}
export const OCASIAO_MAXIMO = 80;
const WHATSAPP_MINIMO = 10;
const WHATSAPP_MAXIMO = 13;

export const MENSAGEM_SUCESSO = 'Cadastro recebido! Já deixamos tudo pronto para a sua chegada.';
export const MENSAGEM_SEM_LINK = 'Para fazer o pré-check-in, abra o link que a anfitriã enviou para você.';

const MENSAGENS_DE_CAMPO = Object.freeze({
  nome: 'Escreva o nome completo, com sobrenome.',
  cpf: 'Confira o CPF: os números não fecham.',
  cpfRepetido: 'Este CPF já está em outra pessoa da lista.',
  whatsapp: 'Informe o WhatsApp com DDD.',
  email: 'Confira o e-mail.',
  chegada: 'Escolha um horário da lista.',
  placa: `Confira as placas: até ${MAXIMO_CARROS} carros, separadas por vírgula.`,
  ocasiao: `Use até ${OCASIAO_MAXIMO} caracteres.`,
  aceitaTermos: 'Marque esta confirmação para concluir o cadastro.',
  aceitaOfertas: 'Não entendi esta opção. Marque ou desmarque de novo.',
  hospedes: mensagemDoLimite(MAXIMO_PESSOAS),
});

const MENSAGENS_DE_ERRO = Object.freeze({
  token_malformado: 'Este link não é válido. Abra o link que a anfitriã enviou para você.',
  token_invalido: 'Este link não é válido. Abra o link que a anfitriã enviou para você.',
  fora_do_periodo: 'Este link não está mais valendo. Fale com a anfitriã para receber um novo.',
  muitas_tentativas: 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.',
  dados_invalidos: 'Confira os dados e envie de novo.',
});
const MENSAGEM_ERRO_PADRAO = 'Não conseguimos gravar o cadastro agora. Tente de novo em instantes; se continuar, fale com a anfitriã.';

/** Erros em que tentar de novo não adianta: o link em si não serve. */
const ERROS_DO_LINK = new Set(['token_malformado', 'token_invalido', 'fora_do_periodo']);
export const erroEhDoLink = (codigo) => ERROS_DO_LINK.has(codigo);

// ── Token ──────────────────────────────────────────────────────────────────

export function lerTokenDoHash(hash) {
  if (typeof hash !== 'string') return null;
  const parametros = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const token = parametros.get('reserva');
  return token && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ? token : null;
}

// ── CPF e demais campos ────────────────────────────────────────────────────

export function apenasDigitos(texto) {
  return typeof texto === 'string' ? texto.replace(/\D/g, '') : '';
}

/** Máscara progressiva: "12345678901" → "123.456.789-01" (sobras são cortadas). */
export function mascararCpf(texto) {
  const d = apenasDigitos(texto).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

function digitoVerificador(digitos) {
  const pesoInicial = digitos.length + 1;
  const soma = [...digitos].reduce((total, digito, i) => total + Number(digito) * (pesoInicial - i), 0);
  const resto = (soma * 10) % 11;
  return resto === 10 ? 0 : resto;
}

export function cpfValido(texto) {
  if (typeof texto !== 'string' || /[^\d.\-\s]/.test(texto)) return false;
  const d = apenasDigitos(texto);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  return digitoVerificador(d.slice(0, 9)) === Number(d[9])
    && digitoVerificador(d.slice(0, 10)) === Number(d[10]);
}

export function normalizarNome(texto) {
  return typeof texto === 'string' ? texto.trim().replace(/\s+/g, ' ') : '';
}

function nomeValido(texto) {
  const nome = normalizarNome(texto);
  return nome.length >= NOME_MINIMO && nome.length <= NOME_MAXIMO && nome.split(' ').length >= 2;
}

function whatsappValido(texto) {
  const d = apenasDigitos(texto);
  return d.length >= WHATSAPP_MINIMO && d.length <= WHATSAPP_MAXIMO;
}

export function normalizarEmail(texto) {
  return typeof texto === 'string' ? texto.trim().toLowerCase() : '';
}

function emailValido(texto) {
  const email = normalizarEmail(texto);
  return email.length <= EMAIL_MAXIMO && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const chegadaValida = (texto) => texto === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(texto);
const textoCurto = (texto, maximo) => typeof texto === 'string' && texto.trim().length <= maximo;

const VALIDADORES = Object.freeze({
  nome: nomeValido,
  cpf: cpfValido,
  whatsapp: whatsappValido,
  email: emailValido,
  chegada: chegadaValida,
  placa: placasValidas,
  ocasiao: (texto) => textoCurto(texto, OCASIAO_MAXIMO),
  aceitaTermos: (valor) => valor === true,
  aceitaOfertas: (valor) => typeof valor === 'boolean',
});

/** Último pedaço do caminho do servidor: "hospedes.2.nome" → "nome". */
const tipoDoCampo = (campo) => String(campo ?? '').split('.').pop();

/** Mensagem do erro de um campo, pelo caminho ("responsavel.cpf") ou pelo tipo ("cpf"). */
export function mensagemDoCampo(campo) {
  return MENSAGENS_DE_CAMPO[tipoDoCampo(campo)] ?? MENSAGENS_DE_ERRO.dados_invalidos;
}

/** Valida um campo isolado (usado ao sair do campo). Devolve a mensagem ou null. */
export function validarCampo(tipo, valor) {
  const validador = VALIDADORES[tipo];
  if (!validador) return null;
  return validador(valor) ? null : MENSAGENS_DE_CAMPO[tipo];
}

function errosDaPessoa(pessoa, prefixo, campos) {
  return campos
    .filter((tipo) => !VALIDADORES[tipo](pessoa?.[tipo] ?? ''))
    .map((tipo) => ({ campo: `${prefixo}.${tipo}`, mensagem: MENSAGENS_DE_CAMPO[tipo] }));
}

function errosDeCpfRepetido(pessoas, caminhos) {
  const vistos = new Set();
  return pessoas.flatMap((pessoa, i) => {
    const cpf = apenasDigitos(pessoa?.cpf);
    if (!cpfValido(pessoa?.cpf ?? '')) return [];
    if (vistos.has(cpf)) return [{ campo: `${caminhos[i]}.cpf`, mensagem: MENSAGENS_DE_CAMPO.cpfRepetido }];
    vistos.add(cpf);
    return [];
  });
}

/**
 * Espelha `validarCadastro` do servidor. `valores.pessoas[0]` é o responsável.
 * Devolve a lista de erros na ordem em que os campos aparecem na tela
 * (vazia = pode enviar); cada erro tem o `campo` no formato que o servidor usa.
 */
export function validarFormulario(valores, { maximoPessoas = MAXIMO_PESSOAS } = {}) {
  const pessoas = Array.isArray(valores?.pessoas) ? valores.pessoas : [];
  const caminhos = pessoas.map((_, i) => (i === 0 ? 'responsavel' : `hospedes.${i - 1}`));
  const repetidos = errosDeCpfRepetido(pessoas, caminhos);

  const errosDasPessoas = (pessoas.length === 0 ? [{}] : pessoas).flatMap((pessoa, i) => {
    const prefixo = caminhos[i] ?? 'responsavel';
    const campos = i === 0 ? ['nome', 'cpf', 'whatsapp', 'email'] : ['nome', 'cpf'];
    return [...errosDaPessoa(pessoa, prefixo, campos), ...repetidos.filter((e) => e.campo === `${prefixo}.cpf`)];
  });

  const excesso = pessoas.length > maximoPessoas
    ? [{ campo: 'hospedes', mensagem: mensagemDoLimite(maximoPessoas) }]
    : [];
  const gerais = ['chegada', 'placa', 'ocasiao']
    .filter((tipo) => !VALIDADORES[tipo](valores?.[tipo] ?? ''))
    .map((tipo) => ({ campo: tipo, mensagem: MENSAGENS_DE_CAMPO[tipo] }));
  const termos = valores?.aceitaTermos === true
    ? []
    : [{ campo: 'aceitaTermos', mensagem: MENSAGENS_DE_CAMPO.aceitaTermos }];

  return [...errosDasPessoas, ...excesso, ...gerais, ...termos];
}

/** Corpo do `enviar`, já normalizado (CPF e WhatsApp só com dígitos, e-mail minúsculo). */
export function montarCorpo(token, valores) {
  const [responsavel = {}, ...demais] = valores.pessoas;
  return {
    token,
    acao: 'enviar',
    responsavel: {
      nome: normalizarNome(responsavel.nome),
      cpf: apenasDigitos(responsavel.cpf),
      whatsapp: apenasDigitos(responsavel.whatsapp),
      email: normalizarEmail(responsavel.email),
    },
    hospedes: demais.map((pessoa) => ({
      nome: normalizarNome(pessoa.nome),
      cpf: apenasDigitos(pessoa.cpf),
    })),
    chegada: valores.chegada ?? '',
    placa: lerPlacas(valores.placa ?? '').join(', '),
    ocasiao: (valores.ocasiao ?? '').trim(),
    aceitaOfertas: valores.aceitaOfertas === true,
    aceitaTermos: valores.aceitaTermos === true,
  };
}

// ── Do erro da API para a tela ─────────────────────────────────────────────

/** Id do elemento que recebe o foco para um `campo` devolvido pelo servidor. */
export function idDoCampo(campo) {
  if (typeof campo !== 'string') return null;
  const pessoa = /^(?:(responsavel)|hospedes\.(\d+))\.(nome|cpf|whatsapp|email)$/.exec(campo);
  if (pessoa) {
    const indice = pessoa[1] ? 0 : Number(pessoa[2]) + 1;
    return `cadastro-pessoa-${indice}-${pessoa[3]}`;
  }
  const fixos = {
    hospedes: 'cadastro-adicionar',
    chegada: 'cadastro-chegada',
    placa: 'cadastro-placa',
    ocasiao: 'cadastro-ocasiao',
    aceitaTermos: 'cadastro-termos',
    aceitaOfertas: 'cadastro-ofertas',
  };
  return fixos[campo] ?? null;
}

/**
 * Traduz `{ error, campo }` da API: a mensagem para a região aria-live, a mensagem
 * do campo (quando houver) e o id de quem recebe o foco.
 */
export function traduzirErro(codigo, campo) {
  const idFoco = codigo === 'dados_invalidos' ? idDoCampo(campo) : null;
  if (idFoco) {
    return {
      mensagem: 'Confira o campo destacado e envie de novo.',
      mensagemDoCampo: mensagemDoCampo(campo),
      idFoco,
    };
  }
  return { mensagem: MENSAGENS_DE_ERRO[codigo] ?? MENSAGEM_ERRO_PADRAO, mensagemDoCampo: null, idFoco: null };
}

// ── Datas da reserva ───────────────────────────────────────────────────────

const formatadorBrasilia = new Intl.DateTimeFormat('en-US', {
  timeZone: FUSO,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** ISO → "sex, 20/11 às 14h" (ou "14h30"), sempre no horário de Brasília. */
export function formatarInstante(iso) {
  const data = new Date(typeof iso === 'string' ? iso : NaN);
  if (Number.isNaN(data.getTime())) throw new RangeError('Data inválida.');
  const p = Object.fromEntries(formatadorBrasilia.formatToParts(data).map((x) => [x.type, x.value]));
  const diaDaSemana = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day))).getUTCDay();
  const minutos = p.minute === '00' ? '' : p.minute;
  return `${DIAS_DA_SEMANA[diaDaSemana]}, ${p.day}/${p.month} às ${Number(p.hour)}h${minutos}`;
}

export function formatarEstadia(reserva) {
  return `${formatarInstante(reserva?.entrada)} → ${formatarInstante(reserva?.saida)}`;
}

// ── Chamadas à API ─────────────────────────────────────────────────────────

async function chamarApi(corpo, fetchFn) {
  try {
    const resposta = await fetchFn(ENDPOINT_PRE_CHECKIN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    if (resposta.status === 429) return { ok: false, erro: 'muitas_tentativas' };

    let dados;
    try {
      dados = await resposta.json();
    } catch {
      return { ok: false, erro: ERRO_RESPOSTA_INVALIDA };
    }
    if (dados?.success === true) return { ok: true, dados: dados.data ?? dados };
    if (dados?.success === false && typeof dados.error === 'string') {
      const falha = { ok: false, erro: dados.error };
      return typeof dados.campo === 'string' ? { ...falha, campo: dados.campo } : falha;
    }
    return { ok: false, erro: ERRO_RESPOSTA_INVALIDA };
  } catch {
    return { ok: false, erro: ERRO_REDE };
  }
}

const GUIA_SEM_PORTAO = '/';
const FORMATO_DO_GUIA = /^\/#portao=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Caminho do guia com o portão da reserva; fora do formato esperado, só o guia. */
export function lerGuia(valor) {
  return typeof valor === 'string' && FORMATO_DO_GUIA.test(valor) ? valor : GUIA_SEM_PORTAO;
}

export async function verReserva(token, fetchFn = globalThis.fetch) {
  const resultado = await chamarApi({ token, acao: 'ver' }, fetchFn);
  if (!resultado.ok) return resultado;
  const { reserva, enviado, nomes, limitePessoas, guia } = resultado.dados;
  const formatoValido = typeof reserva?.entrada === 'string'
    && typeof reserva?.saida === 'string'
    && typeof enviado === 'boolean'
    && Array.isArray(nomes)
    && nomes.every((nome) => typeof nome === 'string');
  if (!formatoValido) return { ok: false, erro: ERRO_RESPOSTA_INVALIDA };
  return {
    ok: true,
    reserva: { entrada: reserva.entrada, saida: reserva.saida },
    limitePessoas: lerLimite(limitePessoas),
    enviado,
    nomes: [...nomes],
    guia: lerGuia(guia),
  };
}

export async function enviarCadastro(corpo, fetchFn = globalThis.fetch) {
  const resultado = await chamarApi(corpo, fetchFn);
  if (!resultado.ok) return resultado;
  const total = Number.isInteger(resultado.dados.total) ? resultado.dados.total : 1 + corpo.hospedes.length;
  return { ok: true, total, guia: lerGuia(resultado.dados.guia) };
}

// ── Interface (só no navegador) ────────────────────────────────────────────

const CAMPOS_DA_PESSOA = Object.freeze({
  nome: { rotulo: 'Nome completo', type: 'text', autocomplete: 'name', maxlength: NOME_MAXIMO, autocapitalize: 'words' },
  cpf: { rotulo: 'CPF', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 14, placeholder: '000.000.000-00' },
  whatsapp: { rotulo: 'WhatsApp com DDD', type: 'tel', inputmode: 'numeric', autocomplete: 'tel-national', maxlength: 20, placeholder: '61 9 9999-9999' },
  email: { rotulo: 'E-mail', type: 'email', inputmode: 'email', autocomplete: 'email', maxlength: EMAIL_MAXIMO, autocapitalize: 'none' },
});
const pessoaVazia = () => ({ nome: '', cpf: '', whatsapp: '', email: '' });
const doisDigitos = (numero) => String(numero).padStart(2, '0');

function criarElemento(tag, classe, texto) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (texto !== undefined) elemento.textContent = texto;
  return elemento;
}

function mostrarErroNoCampo(controle, mensagem) {
  const erro = document.getElementById(`${controle.id}-erro`);
  if (!erro) return;
  erro.textContent = mensagem ?? '';
  erro.hidden = !mensagem;
  if (mensagem) {
    controle.setAttribute('aria-invalid', 'true');
    controle.setAttribute('aria-describedby', erro.id);
    controle.removeAttribute('data-valido');
  } else {
    controle.removeAttribute('aria-invalid');
    controle.removeAttribute('aria-describedby');
  }
}

function criarCampoDaPessoa(indice, tipo, valor) {
  const definicao = CAMPOS_DA_PESSOA[tipo];
  const id = `cadastro-pessoa-${indice}-${tipo}`;
  const campo = criarElemento('div', 'cadastro-campo');
  const rotulo = criarElemento('label', 'cadastro-rotulo', definicao.rotulo);
  rotulo.htmlFor = id;

  const entrada = criarElemento('input', 'cadastro-input');
  entrada.id = id;
  entrada.name = `pessoa-${indice}-${tipo}`;
  entrada.value = valor ?? '';
  entrada.dataset.tipo = tipo;
  entrada.setAttribute('aria-required', 'true');
  entrada.placeholder = definicao.placeholder ?? ' ';
  for (const atributo of ['type', 'inputmode', 'maxlength', 'autocapitalize']) {
    if (definicao[atributo] !== undefined) entrada.setAttribute(atributo, definicao[atributo]);
  }
  // Só o responsável aproveita o preenchimento automático do aparelho.
  entrada.setAttribute('autocomplete', indice === 0 ? definicao.autocomplete : 'off');

  const erro = criarElemento('p', 'cadastro-erro');
  erro.id = `${id}-erro`;
  erro.hidden = true;

  entrada.addEventListener('input', () => {
    if (tipo === 'cpf') entrada.value = mascararCpf(entrada.value);
    if (entrada.getAttribute('aria-invalid') === 'true') mostrarErroNoCampo(entrada, null);
    entrada.removeAttribute('data-valido');
  });
  entrada.addEventListener('blur', () => {
    if (entrada.value.trim() === '') return;
    const mensagem = validarCampo(tipo, entrada.value);
    mostrarErroNoCampo(entrada, mensagem);
    if (!mensagem) entrada.dataset.valido = 'true';
  });

  campo.append(rotulo, entrada, erro);
  return campo;
}

function criarCartaoDaPessoa(indice, pessoa, aoRemover) {
  const cartao = criarElemento('fieldset', 'cadastro-pessoa');
  const legenda = criarElemento('legend', 'cadastro-legenda');
  legenda.append(
    criarElemento('span', 'cadastro-numero', doisDigitos(indice + 1)),
    criarElemento('span', 'cadastro-papel', indice === 0 ? 'Responsável' : 'Hóspede'),
  );
  cartao.append(legenda);

  if (indice > 0) {
    const remover = criarElemento('button', 'cadastro-remover', 'Remover');
    remover.type = 'button';
    remover.setAttribute('aria-label', `Remover a pessoa ${doisDigitos(indice + 1)}`);
    remover.addEventListener('click', () => aoRemover(indice));
    cartao.append(remover);
  }

  const tipos = indice === 0 ? ['nome', 'cpf', 'whatsapp', 'email'] : ['nome', 'cpf'];
  const campos = criarElemento('div', 'cadastro-campos');
  campos.append(...tipos.map((tipo) => criarCampoDaPessoa(indice, tipo, pessoa[tipo])));
  cartao.append(campos);
  return cartao;
}

function iniciarCadastro() {
  const el = Object.fromEntries([
    'aviso', 'aviso-titulo', 'aviso-texto', 'tentar', 'estadia', 'resumo', 'resumo-titulo', 'resultado',
    'nomes', 'refazer', 'form', 'pessoas', 'adicionar', 'contagem', 'chegada', 'placa', 'ocasiao',
    'ofertas', 'termos', 'enviar', 'status', 'titulo-pessoas', 'limite', 'guia',
  ].map((nome) => [nome, document.getElementById(`cadastro-${nome}`)]));
  if (Object.values(el).some((elemento) => !elemento)) return;

  let token = null;
  let enviando = false;
  // Limite desta reserva: 6, salvo ajuste do anfitrião (vem do servidor ao abrir).
  let limite = MAXIMO_PESSOAS;

  function mostrarSecao(nome) {
    for (const secao of ['aviso', 'resumo', 'form']) el[secao].hidden = secao !== nome;
  }

  function mostrarAviso(titulo, texto, podeTentar = false) {
    el['aviso-titulo'].textContent = titulo;
    el['aviso-texto'].textContent = texto;
    el.tentar.hidden = !podeTentar;
    mostrarSecao('aviso');
  }

  function lerPessoas() {
    return [...el.pessoas.querySelectorAll('.cadastro-pessoa')].map((cartao) => ({
      ...pessoaVazia(),
      ...Object.fromEntries([...cartao.querySelectorAll('.cadastro-input')].map((c) => [c.dataset.tipo, c.value])),
    }));
  }

  function desenharPessoas(pessoas, indiceNovo = -1) {
    el.pessoas.replaceChildren(...pessoas.map((pessoa, i) => criarCartaoDaPessoa(i, pessoa, removerPessoa)));
    el.pessoas.children[indiceNovo]?.classList.add('cadastro-pessoa-nova');
    const cheio = pessoas.length >= limite;
    el.adicionar.setAttribute('aria-disabled', String(cheio));
    el.contagem.textContent = cheio
      ? `${limite} de ${limite} pessoas: a lista está completa.`
      : `${pessoas.length} de ${limite} pessoas`;
  }

  function removerPessoa(indice) {
    desenharPessoas(lerPessoas().filter((_, i) => i !== indice));
    el.adicionar.focus();
  }

  function lerValores() {
    return {
      pessoas: lerPessoas(),
      chegada: el.chegada.value,
      placa: el.placa.value,
      ocasiao: el.ocasiao.value,
      aceitaOfertas: el.ofertas.checked,
      aceitaTermos: el.termos.checked,
    };
  }

  function limparFormulario() {
    desenharPessoas([pessoaVazia()]);
    for (const campo of [el.chegada, el.placa, el.ocasiao]) campo.value = '';
    el.ofertas.checked = false;
    el.termos.checked = false;
    for (const campo of [el.chegada, el.placa, el.ocasiao, el.termos]) mostrarErroNoCampo(campo, null);
    el.status.textContent = '';
  }

  function mostrarResumo(nomes, acabouDeEnviar, guia) {
    el.guia.setAttribute('href', guia);
    el['resumo-titulo'].textContent = acabouDeEnviar ? 'Tudo certo' : 'Cadastro já enviado';
    el.resultado.textContent = acabouDeEnviar
      ? MENSAGEM_SUCESSO
      : 'Estes são os nomes que seguem para a portaria do condomínio.';
    el.nomes.replaceChildren(...nomes.map((nome) => criarElemento('li', 'cadastro-nome', nome)));
    mostrarSecao('resumo');
    if (acabouDeEnviar) el['resumo-titulo'].focus();
  }

  function mostrarErros(erros) {
    for (const erro of erros) {
      const controle = document.getElementById(idDoCampo(erro.campo) ?? '');
      if (controle) mostrarErroNoCampo(controle, erro.mensagem);
    }
    const primeiro = document.getElementById(idDoCampo(erros[0].campo) ?? '');
    primeiro?.focus();
  }

  function marcarEnvio(ativo) {
    enviando = ativo;
    el.enviar.setAttribute('aria-disabled', String(ativo));
    el.enviar.textContent = ativo ? 'Enviando…' : 'Enviar cadastro';
  }

  async function carregar() {
    token = lerTokenDoHash(window.location.hash);
    el.estadia.hidden = true;
    if (!token) {
      mostrarAviso('Link incompleto', MENSAGEM_SEM_LINK);
      return;
    }
    mostrarAviso('Um instante', 'Carregando o seu cadastro…');
    const resultado = await verReserva(token);
    if (!resultado.ok) {
      const { mensagem } = traduzirErro(resultado.erro);
      const doLink = erroEhDoLink(resultado.erro);
      mostrarAviso(
        doLink ? 'Link fora de uso' : 'Não deu certo agora',
        doLink ? mensagem : 'Não conseguimos abrir o seu cadastro agora. Tente de novo em instantes; se continuar, fale com a anfitriã.',
        !doLink,
      );
      return;
    }
    limite = resultado.limitePessoas;
    el['titulo-pessoas'].textContent = tituloDasPessoas(limite);
    el.limite.textContent = textoDoLimite(limite);
    try {
      el.estadia.textContent = formatarEstadia(resultado.reserva);
      el.estadia.hidden = false;
    } catch {
      el.estadia.hidden = true;
    }
    limparFormulario();
    if (resultado.enviado) mostrarResumo(resultado.nomes, false, resultado.guia);
    else mostrarSecao('form');
  }

  el.adicionar.addEventListener('click', () => {
    if (el.adicionar.getAttribute('aria-disabled') === 'true') return;
    const pessoas = [...lerPessoas(), pessoaVazia()];
    desenharPessoas(pessoas, pessoas.length - 1);
    document.getElementById(`cadastro-pessoa-${pessoas.length - 1}-nome`)?.focus();
  });

  for (const [campo, tipo] of [[el.placa, 'placa'], [el.ocasiao, 'ocasiao']]) {
    campo.addEventListener('blur', () => mostrarErroNoCampo(campo, validarCampo(tipo, campo.value)));
  }
  el.termos.addEventListener('change', () => {
    if (el.termos.checked) mostrarErroNoCampo(el.termos, null);
  });

  el.form.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    if (enviando || !token) return;
    const valores = lerValores();
    const erros = validarFormulario(valores, { maximoPessoas: limite });
    if (erros.length > 0) {
      mostrarErros(erros);
      el.status.textContent = erros.length === 1
        ? 'Falta ajustar 1 campo, destacado acima.'
        : `Falta ajustar ${erros.length} campos, destacados acima.`;
      return;
    }

    marcarEnvio(true);
    el.status.textContent = 'Enviando o cadastro…';
    const corpo = montarCorpo(token, valores);
    const resultado = await enviarCadastro(corpo);
    marcarEnvio(false);

    if (resultado.ok) {
      el.status.textContent = '';
      mostrarResumo([corpo.responsavel.nome, ...corpo.hospedes.map((hospede) => hospede.nome)], true, resultado.guia);
      return;
    }
    const traducao = traduzirErro(resultado.erro, resultado.campo);
    el.status.textContent = traducao.mensagem;
    if (traducao.idFoco) {
      const mensagem = resultado.campo === 'hospedes' ? mensagemDoLimite(limite) : traducao.mensagemDoCampo;
      mostrarErros([{ campo: resultado.campo, mensagem }]);
    }
  });

  el.refazer.addEventListener('click', () => {
    limparFormulario();
    mostrarSecao('form');
    document.getElementById('cadastro-pessoa-0-nome')?.focus();
  });
  el.tentar.addEventListener('click', carregar);
  window.addEventListener('hashchange', carregar);
  carregar();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarCadastro, { once: true });
  } else {
    iniciarCadastro();
  }
}
