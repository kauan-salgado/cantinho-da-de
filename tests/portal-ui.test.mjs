import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  diasEntre,
  duracaoDaEstadia,
  faseDaEstadia,
  horaCurta,
  lerEstadia,
  passosDaEstadia,
  textoDaFase,
} from '../portal.js';
import {
  FILTROS,
  buscarBase,
  filtrarBase,
  formatarTelefone,
  linkDoWhatsApp,
  mensagemDeErro,
  mensagemDeRetorno,
  numeroDoWhatsApp,
  paraCsv,
  periodoDaEstadia,
  podeConvidar,
  resumoDaBase,
} from '../hospedes.js';
import { linkDoPortal } from '../links.js';
import { criarToken } from '../netlify/functions/lib/token.mjs';

const ler = (arquivo) => readFileSync(new URL(`../${arquivo}`, import.meta.url), 'utf8');
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

// 17/12 14h → 21/12 11h, em Brasília (UTC-3).
const ESTADIA = Object.freeze({
  entrada: new Date('2026-12-17T17:00:00Z'),
  saida: new Date('2026-12-21T14:00:00Z'),
});

describe('portal.js: datas da estadia', () => {
  test('lê as datas de dentro de um token de verdade', () => {
    const token = criarToken({ entrada: ESTADIA.entrada, saida: ESTADIA.saida }, 'segredo-de-teste-bem-comprido-123456');
    assert.deepEqual(lerEstadia(token), ESTADIA);
  });

  test('token ausente, quebrado ou com datas invertidas: null', () => {
    const invertido = `${btoa(JSON.stringify({ e: 20, s: 10 }))}.x`;
    for (const ruim of [null, undefined, '', 'abc', 'abc.def', `${btoa('"texto"')}.x`, invertido]) {
      assert.equal(lerEstadia(ruim), null, String(ruim));
    }
  });

  test('fase: antes, em casa e encerrada', () => {
    assert.equal(faseDaEstadia(ESTADIA, new Date('2026-12-17T16:59:59Z')), 'antes');
    assert.equal(faseDaEstadia(ESTADIA, ESTADIA.entrada), 'em_casa');
    assert.equal(faseDaEstadia(ESTADIA, ESTADIA.saida), 'encerrada');
  });

  test('dias de calendário contam em Brasília, não em UTC', () => {
    // 23h de 16/12 em Brasília já é dia 17 em UTC: ainda falta 1 dia.
    assert.equal(diasEntre(new Date('2026-12-17T02:00:00Z'), ESTADIA.entrada), 1);
    assert.equal(diasEntre(ESTADIA.entrada, ESTADIA.saida), 4);
  });

  test('duração e horários', () => {
    assert.equal(duracaoDaEstadia(ESTADIA), '4 noites');
    assert.equal(duracaoDaEstadia({ entrada: ESTADIA.entrada, saida: new Date('2026-12-18T14:00:00Z') }), '1 noite');
    assert.equal(duracaoDaEstadia({ entrada: new Date('2026-12-13T13:00:00Z'), saida: new Date('2026-12-13T23:00:00Z') }), 'Day use');
    assert.equal(horaCurta(ESTADIA.entrada), '14h');
    assert.equal(horaCurta(new Date('2026-12-17T17:30:00Z')), '14h30');
  });

  test('texto da pílula em cada momento', () => {
    const casos = [
      ['2026-12-07T12:00:00Z', 'Faltam 10 dias'],
      ['2026-12-16T12:00:00Z', 'Chegada amanhã'],
      ['2026-12-17T12:00:00Z', 'Check-in hoje, a partir das 14h'],
      ['2026-12-18T12:00:00Z', 'Vocês estão em casa'],
      ['2026-12-21T12:00:00Z', 'Check-out hoje, até as 11h'],
      ['2026-12-21T15:00:00Z', 'Estadia encerrada'],
    ];
    for (const [quando, esperado] of casos) assert.equal(textoDaFase(ESTADIA, new Date(quando)), esperado, quando);
  });
});

describe('portal.js: passos', () => {
  const antes = new Date('2026-12-10T12:00:00Z');
  const estados = (r) => [r.cadastro.estado, r.faceId.estado, r.chegada.estado];

  test('sem pré-check-in: ele é o passo de agora e o Face ID espera', () => {
    const r = passosDaEstadia({ estadia: ESTADIA, situacao: { cadastrados: 0, ativados: 0 }, celularAtivado: false, agora: antes });
    assert.deepEqual(estados(r), ['agora', 'depois', 'depois']);
    assert.match(r.cadastro.texto, /link de pré-check-in/);
  });

  test('com pré-check-in e celular não ativado: o Face ID é o passo de agora', () => {
    const r = passosDaEstadia({ estadia: ESTADIA, situacao: { cadastrados: 3, ativados: 1 }, celularAtivado: false, agora: antes });
    assert.deepEqual(estados(r), ['feito', 'agora', 'depois']);
    assert.match(r.cadastro.texto, /3 pessoas/);
    assert.match(r.faceId.texto, /1 de 3 já ativou/);
  });

  test('tudo pronto e já em casa: os três feitos', () => {
    const r = passosDaEstadia({ estadia: ESTADIA, situacao: { cadastrados: 1, ativados: 1 }, celularAtivado: true, agora: new Date('2026-12-18T12:00:00Z') });
    assert.deepEqual(estados(r), ['feito', 'feito', 'feito']);
    assert.match(r.cadastro.texto, /1 pessoa na lista/);
  });

  test('a chegada traz horários, datas e a orientação da portaria, sem citar hospedagem', () => {
    const { chegada } = passosDaEstadia({ estadia: ESTADIA, situacao: null, celularAtivado: false, agora: antes });
    assert.match(chegada.texto, /a partir das 14h de quinta-feira, 17 de dezembro/);
    assert.match(chegada.texto, /até as 11h de segunda-feira, 21 de dezembro/);
    assert.match(chegada.texto, /casa 13, como convidado/);
    assert.doesNotMatch(chegada.texto, /airbnb|hosped/i);
  });

  test('servidor fora do ar: não inventa situação', () => {
    const r = passosDaEstadia({ estadia: ESTADIA, situacao: null, celularAtivado: true, agora: antes });
    assert.deepEqual([r.cadastro.estado, r.faceId.estado], ['depois', 'depois']);
    assert.match(r.cadastro.texto, /Não foi possível consultar/);
  });
});

describe('links.js: link do portal', () => {
  test('troca só a página, mantendo o token', () => {
    assert.equal(
      linkDoPortal('https://cantinho-da-de.netlify.app/#portao=aaa.bbb'),
      'https://cantinho-da-de.netlify.app/portal.html#portao=aaa.bbb',
    );
  });

  test('link que não é do portão: vazio', () => {
    for (const ruim of ['', null, 'texto', 'https://cantinho-da-de.netlify.app/', 'https://x.invalid/#reserva=a.b']) {
      assert.equal(linkDoPortal(ruim), '', String(ruim));
    }
  });
});

describe('hospedes.js: base de hóspedes', () => {
  const estadia = (entrada, saida, extras = {}) => ({ reservaId: '1-2', entrada, saida, ocasiao: '', pessoas: 2, responsavel: true, ...extras });
  const MARIA = {
    cpf: '52998224725',
    nome: 'Maria de Teste',
    whatsapp: '61999990000',
    email: 'maria@exemplo.invalid',
    aceitaOfertas: true,
    situacao: 'passou',
    estadias: [
      estadia('2026-10-10T17:00:00.000Z', '2026-10-12T14:00:00.000Z', { ocasiao: 'Aniversário' }),
      estadia('2026-08-01T17:00:00.000Z', '2026-08-03T14:00:00.000Z'),
    ],
  };
  const JOAO = {
    cpf: '11144477735',
    nome: 'João de Teste',
    whatsapp: '',
    email: '',
    aceitaOfertas: false,
    situacao: 'em_casa',
    estadias: [estadia('2026-12-17T17:00:00.000Z', '2026-12-21T14:00:00.000Z', { responsavel: false })],
  };
  const BASE = [JOAO, MARIA];

  test('buscarBase: manda a ação certa e descarta linha malformada', async () => {
    const r = await buscarBase('senha', async (url, init) => {
      assert.equal(url, '/api/cadastros');
      assert.deepEqual(JSON.parse(init.body), { senha: 'senha', acao: 'base' });
      return json({ success: true, hospedes: [MARIA, { nome: 'Sem CPF' }, { ...JOAO, estadias: [] }, null] });
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.hospedes.map((p) => p.nome), ['Maria de Teste']);
  });

  test('buscarBase: senha errada, 429, resposta ruim e rede', async () => {
    assert.deepEqual(await buscarBase('x', async () => json({ success: false, error: 'senha_invalida' }, 401)), { ok: false, erro: 'senha_invalida' });
    assert.deepEqual(await buscarBase('x', async () => new Response('', { status: 429 })), { ok: false, erro: 'muitas_tentativas' });
    assert.deepEqual(await buscarBase('x', async () => new Response('<html>')), { ok: false, erro: 'resposta_invalida' });
    assert.deepEqual(await buscarBase('x', async () => { throw new TypeError('rede'); }), { ok: false, erro: 'falha_na_rede' });
    assert.equal(mensagemDeErro('senha_invalida'), 'Senha incorreta.');
    assert.match(mensagemDeErro('qualquer'), /Não foi possível/);
  });

  test('filtros: ofertas, retorno e quem já foi embora', () => {
    assert.deepEqual(Object.keys(FILTROS), ['todos', 'ofertas', 'retorno', 'passou']);
    assert.deepEqual(filtrarBase(BASE).length, 2);
    for (const filtro of ['ofertas', 'retorno', 'passou']) {
      assert.deepEqual(filtrarBase(BASE, { filtro }).map((p) => p.nome), ['Maria de Teste'], filtro);
    }
  });

  test('busca: nome sem acento, CPF, telefone e ocasião', () => {
    const achar = (busca) => filtrarBase(BASE, { busca }).map((p) => p.nome);
    assert.deepEqual(achar('joao'), ['João de Teste']);
    assert.deepEqual(achar('529.982'), ['Maria de Teste']);
    assert.deepEqual(achar('99999'), ['Maria de Teste']);
    assert.deepEqual(achar('aniversario'), ['Maria de Teste']);
    assert.deepEqual(achar('  TESTE '), ['João de Teste', 'Maria de Teste']);
    assert.deepEqual(achar('ninguém'), []);
  });

  test('resumo, período e telefone', () => {
    assert.deepEqual(resumoDaBase(BASE), { pessoas: 2, retorno: 1, ofertas: 1, emCasa: 1 });
    assert.equal(periodoDaEstadia(MARIA.estadias[0]), '10/10/2026 a 12/10/2026');
    assert.equal(periodoDaEstadia({ entrada: 'x', saida: 'y' }), '');
    assert.equal(formatarTelefone('61999990000'), '(61) 99999-0000');
    assert.equal(numeroDoWhatsApp('61999990000'), '5561999990000');
    assert.equal(numeroDoWhatsApp('5561999990000'), '5561999990000');
    assert.equal(numeroDoWhatsApp('123'), '');
  });

  test('convite de retorno só para quem aceitou ofertas E já foi embora', () => {
    assert.equal(podeConvidar(MARIA), true);
    assert.equal(podeConvidar({ ...MARIA, aceitaOfertas: false }), false);
    assert.equal(podeConvidar({ ...MARIA, situacao: 'em_casa' }), false); // regra do Airbnb
    assert.equal(podeConvidar({ ...MARIA, situacao: 'futura' }), false);
    assert.equal(podeConvidar({ ...MARIA, whatsapp: '' }), false);

    assert.match(mensagemDeRetorno(MARIA), /^Oi, Maria! /);
    const comConvite = linkDoWhatsApp(MARIA, { comConvite: true });
    assert.ok(comConvite.startsWith('https://wa.me/5561999990000?text=Oi%2C%20Maria'));
    // Quem não pode ser convidado abre só a conversa, sem texto pronto.
    assert.equal(linkDoWhatsApp({ ...MARIA, aceitaOfertas: false }, { comConvite: true }), 'https://wa.me/5561999990000');
    assert.equal(linkDoWhatsApp(JOAO), '');
  });

  test('CSV: cabeçalho, aspas e proteção contra fórmula', () => {
    const csv = paraCsv([{ ...MARIA, nome: '=SOMA(1)"x"' }]);
    const [cabecalho, linha] = csv.split('\r\n');
    assert.equal(cabecalho.split(';').length, 9);
    assert.ok(linha.startsWith(`"'=SOMA(1)""x""";"529.982.247-25";"(61) 99999-0000"`), linha);
    assert.match(linha, /"sim";"2";"10\/10\/2026 a 12\/10\/2026";"Aniversário";"Já passou"$/);
  });
});

describe('páginas novas: marcação', () => {
  test('portal.html tem os ids do portal e do componente do portão', () => {
    const html = ler('portal.html');
    for (const id of [
      'portal-titulo', 'portal-datas', 'portal-fase', 'portal-conteudo', 'portal-sem-link', 'portal-obrigado',
      'portal-portao', 'portal-passo-cadastro', 'portal-passo-faceid', 'portal-passo-chegada',
      'portao', 'portao-abrir', 'portao-ativar', 'portao-ativar-texto', 'portao-ativar-campos', 'portao-cpf',
      'portao-quem', 'portao-ativar-botao', 'portao-ja-ativei', 'portao-trocar', 'portao-estado',
    ]) {
      assert.ok(html.includes(`id="${id}"`), `portal.html sem #${id}`);
    }
    assert.match(html, /noindex, nofollow/);
    assert.match(html, /src="\/portao\.js"/);
    assert.match(html, /src="\/portal\.js"/);
    // O portão avisa a anfitriã pelo telefone deste cartão.
    assert.match(html, /class="contact-role">Anfitriã</);
  });

  test('hospedes.html tem os ids que o script usa e não é indexada', () => {
    const html = ler('hospedes.html');
    const script = ler('hospedes.js');
    for (const id of ['base-form', 'base-senha', 'base-entrar', 'base-status', 'base-acesso', 'base-painel', 'base-fatos', 'base-busca', 'base-filtros', 'base-lista', 'base-contagem', 'base-csv']) {
      assert.ok(html.includes(`id="${id}"`), `hospedes.html sem #${id}`);
      assert.ok(script.includes(`#${id}`), `hospedes.js não usa #${id}`);
    }
    assert.match(html, /noindex, nofollow/);
    assert.match(html, /type="password"/);
  });

  test('as páginas novas não guardam nada no navegador nem montam HTML com texto de hóspede', () => {
    for (const arquivo of ['hospedes.js', 'portal.js']) {
      const script = ler(arquivo);
      assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write/, arquivo);
      assert.doesNotMatch(script, /(local|session)Storage\.setItem/, arquivo);
    }
  });

  test('a página de links aponta para a base e oferece o link do portal', () => {
    assert.match(ler('links.html'), /href="\/hospedes\.html"/);
    assert.match(ler('links.js'), /Copiar link do portal/);
  });
});
