// Pré-check-in: quem vai dormir na casa. Tudo aqui é função pura (sem rede, sem relógio).
//
// O link do cadastro usa o MESMO formato de token de lib/token.mjs, mas assinado com um
// segredo DERIVADO do GATE_LINK_SECRET. Assim o link do cadastro não abre o portão, e o
// link do portão não serve para cadastrar: cada um só confere com o próprio segredo.

import { createHmac } from 'node:crypto';

const DIA_MS = 24 * 60 * 60 * 1000;

/** O link do cadastro vale desde já (até 400 dias antes da entrada) até o check-out. */
export const VALIDADE_ANTES_MS = 400 * DIA_MS;

/** Limite de camas: 6 pessoas dormindo, contando o responsável. */
export const MAXIMO_PESSOAS = 6;

const NOME_MINIMO = 5;
const NOME_MAXIMO = 80;
const EMAIL_MAXIMO = 120;
const PLACA_MAXIMO = 10; // por placa
/** Até 4 carros por reserva. */
export const MAXIMO_CARROS = 4;
const PLACAS_TEXTO_MAXIMO = 60; // o campo inteiro, como digitado
const RE_PLACA = /^[\p{L}\p{N}]+$/u;
const OCASIAO_MAXIMO = 80;
const WHATSAPP_MINIMO = 10;
const WHATSAPP_MAXIMO = 13;
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RE_CONTROLE = /\p{C}/u;
const RE_LETRA = /\p{L}/u;
const RE_RESERVA_ID = /^\d{1,12}-\d{1,12}$/;

export function segredoCadastro(segredoDoLink) {
  if (typeof segredoDoLink !== 'string' || segredoDoLink.length === 0) {
    throw new TypeError('Segredo do link ausente');
  }
  return createHmac('sha256', segredoDoLink).update('cadastro').digest('hex');
}

/** Chave da reserva no banco: "<entrada>-<saída>" em segundos desde 1970. */
export function reservaId({ entrada, saida } = {}) {
  for (const [nome, valor] of [['entrada', entrada], ['saida', saida]]) {
    if (!(valor instanceof Date) || Number.isNaN(valor.getTime())) {
      throw new TypeError(`${nome} precisa ser uma Date válida`);
    }
  }
  return `${Math.floor(entrada.getTime() / 1000)}-${Math.floor(saida.getTime() / 1000)}`;
}

export const reservaIdValido = (texto) => typeof texto === 'string' && RE_RESERVA_ID.test(texto);

const soDigitos = (texto) => texto.replace(/\D/g, '');

function digitoVerificador(digitos, quantidade) {
  let soma = 0;
  for (let i = 0; i < quantidade; i += 1) soma += Number(digitos[i]) * (quantidade + 1 - i);
  const resto = (soma * 10) % 11;
  return resto === 10 ? 0 : resto;
}

/** Aceita com ou sem pontuação. Confere os dois dígitos verificadores. */
export function cpfValido(texto) {
  if (typeof texto !== 'string' || texto.length > 20) return false;
  const digitos = soDigitos(texto);
  if (digitos.length !== 11 || /^(\d)\1{10}$/.test(digitos)) return false;
  return (
    digitoVerificador(digitos, 9) === Number(digitos[9]) &&
    digitoVerificador(digitos, 10) === Number(digitos[10])
  );
}

/** "12345678912" → "***.***.***-12". Qualquer outra coisa vira a máscara sem dígito. */
export function mascararCpf(digitos) {
  const final = typeof digitos === 'string' && /^\d{11}$/.test(digitos) ? digitos.slice(9) : '**';
  return `***.***.***-${final}`;
}

const espacosNormalizados = (texto) => texto.trim().replace(/\s+/g, ' ');

// Devolve o nome normalizado ou null.
function lerNome(valor) {
  if (typeof valor !== 'string') return null;
  const nome = espacosNormalizados(valor);
  if (nome.length < NOME_MINIMO || nome.length > NOME_MAXIMO || RE_CONTROLE.test(nome)) return null;
  const palavras = nome.split(' ').filter((p) => RE_LETRA.test(p));
  return palavras.length >= 2 ? nome : null;
}

const lerCpf = (valor) => (cpfValido(valor) ? soDigitos(valor) : null);

function lerWhatsapp(valor) {
  if (typeof valor !== 'string' || valor.length > 30) return null;
  const digitos = soDigitos(valor);
  return digitos.length >= WHATSAPP_MINIMO && digitos.length <= WHATSAPP_MAXIMO ? digitos : null;
}

function lerEmail(valor) {
  if (typeof valor !== 'string') return null;
  const email = valor.trim().toLowerCase();
  return email.length <= EMAIL_MAXIMO && RE_EMAIL.test(email) ? email : null;
}

// Campo opcional de texto: ausente vale "". Devolve null se inválido.
function lerTextoOpcional(valor, maximo) {
  if (valor === undefined || valor === null) return '';
  if (typeof valor !== 'string') return null;
  const texto = espacosNormalizados(valor);
  return texto.length <= maximo && !RE_CONTROLE.test(texto) ? texto : null;
}

// Placas dos carros: uma ou mais, separadas por vírgula, ponto e vírgula, barra ou quebra
// de linha. Cada uma perde espaços e hífen e fica em maiúsculas ("abc-1234" → "ABC1234").
// Devolve "ABC1D23, XYZ9K88", "" se vazio, ou null se inválido.
function lerPlacas(valor) {
  if (valor === undefined || valor === null) return '';
  if (typeof valor !== 'string' || valor.length > PLACAS_TEXTO_MAXIMO) return null;
  const placas = valor
    .split(/[,;/\n]+/)
    .map((p) => p.replace(/[\s-]/g, '').toUpperCase())
    .filter((p) => p !== '');
  if (placas.length > MAXIMO_CARROS) return null;
  if (placas.some((p) => p.length > PLACA_MAXIMO || !RE_PLACA.test(p))) return null;
  return [...new Set(placas)].join(', ');
}

const ehObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const recusa = (campo) => ({ ok: false, campo });

/**
 * Confere o corpo de { acao: "enviar" }. Devolve { ok: true, dados } com tudo normalizado
 * ou { ok: false, campo } com o PRIMEIRO campo com problema, no formato que a tela usa:
 * "responsavel.cpf", "hospedes" (lista inválida ou gente demais), "hospedes.<i>.nome"
 * (i a partir de 0, na ordem enviada), "chegada", "placa", "ocasiao", "aceitaOfertas",
 * "aceitaTermos". CPF repetido aponta para a segunda ocorrência.
 * `maximoPessoas`: o limite desta reserva (6, salvo ajuste do anfitrião), contando o responsável.
 */
export function validarCadastro(corpo, { maximoPessoas = MAXIMO_PESSOAS } = {}) {
  if (!ehObjeto(corpo)) return recusa('responsavel');
  const { responsavel, hospedes, aceitaOfertas, aceitaTermos } = corpo;

  if (!ehObjeto(responsavel)) return recusa('responsavel');
  const titular = {
    nome: lerNome(responsavel.nome),
    cpf: lerCpf(responsavel.cpf),
    whatsapp: lerWhatsapp(responsavel.whatsapp),
    email: lerEmail(responsavel.email),
  };
  for (const campo of ['nome', 'cpf', 'whatsapp', 'email']) {
    if (titular[campo] === null) return recusa(`responsavel.${campo}`);
  }

  if (!Array.isArray(hospedes) || hospedes.length > maximoPessoas - 1) return recusa('hospedes');
  const cpfsVistos = new Set([titular.cpf]);
  const demais = [];
  for (const [i, hospede] of hospedes.entries()) {
    if (!ehObjeto(hospede)) return recusa(`hospedes.${i}.nome`);
    const nome = lerNome(hospede.nome);
    if (nome === null) return recusa(`hospedes.${i}.nome`);
    const cpf = lerCpf(hospede.cpf);
    if (cpf === null || cpfsVistos.has(cpf)) return recusa(`hospedes.${i}.cpf`);
    cpfsVistos.add(cpf);
    demais.push({ nome, cpf });
  }

  const chegada = corpo.chegada ?? '';
  if (chegada !== '' && (typeof chegada !== 'string' || !RE_HORA.test(chegada))) return recusa('chegada');
  const placa = lerPlacas(corpo.placa);
  if (placa === null) return recusa('placa');
  const ocasiao = lerTextoOpcional(corpo.ocasiao, OCASIAO_MAXIMO);
  if (ocasiao === null) return recusa('ocasiao');

  if (typeof aceitaOfertas !== 'boolean') return recusa('aceitaOfertas');
  if (aceitaTermos !== true) return recusa('aceitaTermos');

  return {
    ok: true,
    dados: {
      responsavel: titular,
      hospedes: demais,
      chegada,
      placa: placa.toUpperCase(),
      ocasiao,
      aceitaOfertas,
    },
  };
}

/**
 * Dados validados + período da reserva + instante do envio → o JSON que a função SQL
 * `registrar_pre_checkin` recebe (ver supabase/schema.sql). O responsável é sempre o
 * primeiro. Contato e aceite de ofertas são só dele; o consentimento vale para todos.
 */
export function montarRegistro(dados, { entrada, saida }, instante) {
  const quando = instante.toISOString();
  const pessoa = (p, ehResponsavel) => ({
    nome: p.nome,
    cpf: p.cpf,
    responsavel: ehResponsavel,
    whatsapp: ehResponsavel ? p.whatsapp : null,
    email: ehResponsavel ? p.email : null,
    aceita_ofertas: ehResponsavel ? dados.aceitaOfertas : false,
    consentimento_em: quando,
  });
  return {
    id: reservaId({ entrada, saida }),
    entrada: entrada.toISOString(),
    saida: saida.toISOString(),
    chegada: dados.chegada,
    placa: dados.placa,
    ocasiao: dados.ocasiao,
    enviado_em: quando,
    hospedes: [pessoa(dados.responsavel, true), ...dados.hospedes.map((h) => pessoa(h, false))],
  };
}
