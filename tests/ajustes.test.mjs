// Ajuste por reserva (horário de check-in, de check-out e limite de pessoas): a biblioteca
// pura e o efeito em cada função (portão, Face ID, pré-check-in e painel do anfitrião).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FOLGA_DO_AJUSTE_MS,
  LIMITE_MAXIMO,
  LIMITE_PADRAO,
  foraDoPeriodo,
  lerAjuste,
  limiteDePessoas,
  periodoDoId,
  periodoEfetivo,
  validarAjuste,
} from '../netlify/functions/lib/ajustes.mjs';
import { criarHandler as criarPortao } from '../netlify/functions/abrir-portao.mjs';
import { criarHandler as criarPasskey } from '../netlify/functions/passkey.mjs';
import { criarHandler as criarPreCheckin } from '../netlify/functions/pre-checkin.mjs';
import { criarHandler as criarCadastros } from '../netlify/functions/cadastros.mjs';
import { criarToken } from '../netlify/functions/lib/token.mjs';
import { reservaId, segredoCadastro } from '../netlify/functions/lib/cadastro.mjs';
import { criarDesafio } from '../netlify/functions/lib/webauthn.mjs';
import { criarAutenticador } from './apoio/autenticador.mjs';

// Valores obviamente falsos.
const ENV = Object.freeze({
  GATE_LINK_SECRET: 'segredo-de-teste',
  GATE_ADMIN_SECRET: 'senha-admin-de-teste-123',
  SUPABASE_URL: 'https://projeto-falso.supabase.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'chave-service-role-falsa',
  TUYA_ACCESS_ID: 'id-de-teste',
  TUYA_ACCESS_SECRET: 'segredo-tuya-de-teste',
  TUYA_DEVICE_ID: 'aparelho-de-teste',
  CASA_LAT: '0.000000',
  CASA_LNG: '-25.000000',
});
const ORIGEM = 'https://cantinho-da-de.netlify.app';
// 17/12 14h → 21/12 11h, horário de Brasília (UTC−3).
const ENTRADA = new Date('2026-12-17T17:00:00Z');
const SAIDA = new Date('2026-12-21T14:00:00Z');
const PERIODO = { entrada: ENTRADA, saida: SAIDA };
const ID = reservaId(PERIODO);
const TOKEN_PORTAO = criarToken(PERIODO, ENV.GATE_LINK_SECRET);
const TOKEN_CADASTRO = criarToken(PERIODO, segredoCadastro(ENV.GATE_LINK_SECRET));
const CELULAR = criarAutenticador({ origem: ORIGEM });
const HORA = 60 * 60 * 1000;
const CPFS = ['52998224725', '11144477735', '39053344705', '86288366757', '71460238001', '12345678909', '98765432100'];

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

// Banco de mentira: guarda os ajustes e responde o mínimo das outras tabelas.
function criarBanco({ ajustes = [], fora = false } = {}) {
  const estado = { ajustes: [...ajustes], gravados: [], periodos: [], registros: [] };
  const tuya = [];
  const fetch = async (endereco, init) => {
    const url = new URL(endereco);
    if (!String(endereco).startsWith(ENV.SUPABASE_URL)) {
      tuya.push(String(endereco));
      return String(endereco).includes('/token')
        ? json({ success: true, result: { access_token: 'token-de-teste', expire_time: 7200 } })
        : json({ success: true, result: true });
    }
    if (fora) throw new TypeError('fetch failed');
    const tabela = url.pathname.split('/').pop();
    const q = url.searchParams;
    if (tabela === 'ajustes_reserva' && init.method === 'GET') {
      const id = q.get('reserva_id')?.replace(/^eq\./, '');
      return json(estado.ajustes.filter((a) => !id || a.reserva_id === id));
    }
    if (tabela === 'ajustes_reserva' && init.method === 'POST') {
      const linha = JSON.parse(init.body);
      estado.gravados.push({ linha, prefer: init.headers.prefer, busca: url.search });
      estado.ajustes = [...estado.ajustes.filter((a) => a.reserva_id !== linha.reserva_id), linha];
      return new Response(null, { status: 201 });
    }
    if (tabela === 'reservas' && init.method === 'PATCH') {
      estado.periodos.push({ busca: url.search, corpo: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    if (tabela === 'reservas') return json([]);
    if (tabela === 'registrar_pre_checkin') {
      estado.registros.push(JSON.parse(init.body).p);
      return json(estado.registros.at(-1).hospedes.length);
    }
    if (tabela === 'hospedes') return json([]);
    if (tabela === 'passkeys' && init.method === 'GET') {
      return q.has('credencial_id')
        ? json([{ chave_publica: CELULAR.chavePublica, algoritmo: -7, rotulo: 'Pessoa de Teste' }])
        : json([]);
    }
    if (tabela === 'passkeys') return new Response(null, { status: 204 });
    throw new Error(`pedido inesperado: ${init.method} ${url.pathname}`);
  };
  return { fetch, estado, tuya };
}

function montar(criar, caminho, { agora, banco = criarBanco() } = {}) {
  const linhas = [];
  const anotar = (...a) => linhas.push(a.join(' '));
  const handler = criar({
    env: ENV,
    fetch: banco.fetch,
    agora: () => agora,
    log: { info: anotar, error: anotar, warn: anotar },
    esperar: async () => {},
  });
  const pedir = async (corpo) => {
    const res = await handler(
      new Request(`${ORIGEM}${caminho}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(corpo),
      }),
    );
    return { status: res.status, corpo: await res.json() };
  };
  return { pedir, banco, linhas };
}

const abrirEm = (agora, ajustes) => {
  const m = montar(criarPortao, '/api/abrir-portao', { agora, banco: criarBanco({ ajustes }) });
  const desafio = criarDesafio({ reservaId: ID, agora, segredo: ENV.GATE_LINK_SECRET });
  return m.pedir({ token: TOKEN_PORTAO, desafio, passkey: CELULAR.assinar(desafio), local: { lat: 0.00018, lng: -25, precisao: 12 } }).then((r) => ({ ...r, m }));
};

const pessoa = (i) => ({ nome: `Pessoa de Teste ${'ABCDEFGHIJ'[i]}`, cpf: CPFS[i] });
const envio = (quantos) => ({
  token: TOKEN_CADASTRO,
  acao: 'enviar',
  responsavel: { ...pessoa(0), whatsapp: '(61) 99999-0000', email: 'teste@exemplo.invalid' },
  hospedes: Array.from({ length: quantos - 1 }, (_, i) => pessoa(i + 1)),
  chegada: '',
  placa: '',
  ocasiao: '',
  aceitaOfertas: false,
  aceitaTermos: true,
});

describe('ajustes: biblioteca', () => {
  test('lerAjuste: campo ausente ou inválido vira null', () => {
    assert.deepEqual(lerAjuste(null), { checkin: null, checkout: null, limitePessoas: null });
    assert.deepEqual(lerAjuste({ checkin: '10:00', checkout: '24:00', limite_pessoas: 10 }), {
      checkin: '10:00',
      checkout: null,
      limitePessoas: 10,
    });
    assert.equal(lerAjuste({ limite_pessoas: 31 }).limitePessoas, null);
    assert.equal(lerAjuste({ limite_pessoas: '10' }).limitePessoas, null);
  });

  test('periodoDoId: lê o período do id e recusa id ruim', () => {
    assert.deepEqual(periodoDoId(ID), PERIODO);
    assert.equal(periodoDoId('abc'), null);
    assert.equal(periodoDoId('200-100'), null);
  });

  test('periodoEfetivo: troca só o horário, no mesmo dia de Brasília', () => {
    assert.deepEqual(periodoEfetivo(PERIODO, lerAjuste(null)), PERIODO);
    const efetivo = periodoEfetivo(PERIODO, { checkin: '10:00', checkout: '16:30', limitePessoas: null });
    assert.equal(efetivo.entrada.toISOString(), '2026-12-17T13:00:00.000Z');
    assert.equal(efetivo.saida.toISOString(), '2026-12-21T19:30:00.000Z');
    // Tarde da noite em Brasília já é o dia seguinte em UTC: o dia continua o de Brasília.
    const noite = periodoEfetivo(PERIODO, { checkin: '23:30', checkout: '23:59', limitePessoas: null });
    assert.equal(noite.entrada.toISOString(), '2026-12-18T02:30:00.000Z');
    assert.equal(noite.saida.toISOString(), '2026-12-22T02:59:00.000Z');
  });

  test('o período ajustado fica sempre dentro da folga dada ao token', () => {
    for (const hora of ['00:00', '23:59']) {
      const e = periodoEfetivo(PERIODO, { checkin: hora, checkout: hora, limitePessoas: null });
      assert.ok(Math.abs(e.entrada - ENTRADA) < FOLGA_DO_AJUSTE_MS);
      assert.ok(Math.abs(e.saida - SAIDA) < FOLGA_DO_AJUSTE_MS);
    }
  });

  test('limiteDePessoas: 6 por padrão', () => {
    assert.equal(LIMITE_PADRAO, 6);
    assert.equal(limiteDePessoas(lerAjuste(null)), 6);
    assert.equal(limiteDePessoas({ limitePessoas: 10 }), 10);
  });

  test('foraDoPeriodo: bordas inclusivas e folga antes', () => {
    assert.equal(foraDoPeriodo(PERIODO, ENTRADA), null);
    assert.equal(foraDoPeriodo(PERIODO, SAIDA), null);
    assert.equal(foraDoPeriodo(PERIODO, new Date(ENTRADA.getTime() - 1)), 'antes_da_entrada');
    assert.equal(foraDoPeriodo(PERIODO, new Date(ENTRADA.getTime() - 1), { antesMs: HORA }), null);
    assert.equal(foraDoPeriodo(PERIODO, new Date(SAIDA.getTime() + 1)), 'depois_da_saida');
  });

  test('validarAjuste: aceita, volta ao padrão com vazio e aponta o campo errado', () => {
    assert.deepEqual(validarAjuste({ checkin: '10:00', checkout: '', limitePessoas: 10 }, PERIODO), {
      ok: true,
      ajuste: { checkin: '10:00', checkout: null, limitePessoas: 10 },
    });
    assert.deepEqual(validarAjuste({}, PERIODO).ajuste, { checkin: null, checkout: null, limitePessoas: null });
    assert.equal(validarAjuste({ checkin: '25:00' }, PERIODO).campo, 'checkin');
    assert.equal(validarAjuste({ checkout: '9h' }, PERIODO).campo, 'checkout');
    for (const limite of [0, LIMITE_MAXIMO + 1, 2.5, '10']) {
      assert.equal(validarAjuste({ limitePessoas: limite }, PERIODO).campo, 'limitePessoas');
    }
  });

  test('validarAjuste: recusa check-out que não fica depois do check-in (uso de um dia)', () => {
    const umDia = { entrada: new Date('2026-12-13T13:00:00Z'), saida: new Date('2026-12-13T23:00:00Z') };
    assert.equal(validarAjuste({ checkin: '21:00' }, umDia).campo, 'checkout');
    assert.equal(validarAjuste({ checkin: '09:00', checkout: '22:00' }, umDia).ok, true);
  });
});

describe('ajustes: portão', () => {
  const CEDO = [{ reserva_id: ID, checkin: '10:00', checkout: null, limite_pessoas: null }];
  const TARDE = [{ reserva_id: ID, checkin: null, checkout: '16:00', limite_pessoas: null }];

  test('sem ajuste: 1 h antes do check-in padrão não abre', async () => {
    const r = await abrirEm(new Date(ENTRADA.getTime() - HORA), []);
    assert.deepEqual([r.status, r.corpo.error, r.m.banco.tuya.length], [403, 'fora_do_periodo', 0]);
  });

  test('check-in adiantado para 10h: abre às 10h, não às 9h59', async () => {
    const dez = new Date('2026-12-17T13:00:00Z');
    assert.equal((await abrirEm(dez, CEDO)).status, 200);
    const r = await abrirEm(new Date(dez.getTime() - 60_000), CEDO);
    assert.deepEqual([r.status, r.corpo.error, r.m.banco.tuya.length], [403, 'fora_do_periodo', 0]);
  });

  test('check-in atrasado para 19h: às 15h (dentro do link) não abre', async () => {
    const tarde = [{ reserva_id: ID, checkin: '19:00', checkout: null, limite_pessoas: null }];
    const r = await abrirEm(new Date('2026-12-17T18:00:00Z'), tarde);
    assert.deepEqual([r.status, r.corpo.error], [403, 'fora_do_periodo']);
  });

  test('check-out estendido para 16h: abre até as 16h, não às 16h01', async () => {
    const dezesseis = new Date('2026-12-21T19:00:00Z');
    assert.equal((await abrirEm(dezesseis, TARDE)).status, 200);
    assert.equal((await abrirEm(new Date(dezesseis.getTime() + 60_000), TARDE)).status, 403);
  });

  test('check-out adiantado para 9h: às 10h (dentro do link) não abre', async () => {
    const cedo = [{ reserva_id: ID, checkin: null, checkout: '09:00', limite_pessoas: null }];
    assert.equal((await abrirEm(new Date('2026-12-21T13:00:00Z'), cedo)).status, 403);
  });

  test('ajuste de outra reserva não vale para esta', async () => {
    const outra = [{ reserva_id: '100-200', checkin: '10:00', checkout: null, limite_pessoas: null }];
    assert.equal((await abrirEm(new Date('2026-12-17T13:00:00Z'), outra)).status, 403);
  });

  test('banco fora do ar: não abre (falha fechada), mesmo dentro do período do link', async () => {
    const agora = new Date('2026-12-18T12:00:00Z');
    const m = montar(criarPortao, '/api/abrir-portao', { agora, banco: criarBanco({ fora: true }) });
    const desafio = criarDesafio({ reservaId: ID, agora, segredo: ENV.GATE_LINK_SECRET });
    const r = await m.pedir({ token: TOKEN_PORTAO, desafio, passkey: CELULAR.assinar(desafio), local: { lat: 0.00018, lng: -25, precisao: 12 } });
    assert.deepEqual([r.status, r.corpo.error, m.banco.tuya.length], [502, 'falha_na_biometria', 0]);
  });

  test('mais de 24 h fora do período do link: recusa sem consultar o banco', async () => {
    const m = montar(criarPortao, '/api/abrir-portao', {
      agora: new Date(SAIDA.getTime() + 25 * HORA),
      banco: criarBanco({ fora: true }),
    });
    const r = await m.pedir({ token: TOKEN_PORTAO });
    assert.deepEqual([r.status, r.corpo.error], [403, 'fora_do_periodo']);
  });
});

describe('ajustes: Face ID', () => {
  const opcoes = (agora, ajustes) =>
    montar(criarPasskey, '/api/passkey', { agora, banco: criarBanco({ ajustes }) }).pedir({
      token: TOKEN_PORTAO,
      acao: 'opcoes',
    });

  test('opcoes devolve o período que vale (ajustado)', async () => {
    const r = await opcoes(new Date('2026-12-10T12:00:00Z'), [
      { reserva_id: ID, checkin: '10:00', checkout: '16:00', limite_pessoas: null },
    ]);
    assert.equal(r.status, 200);
    assert.deepEqual([r.corpo.entrada, r.corpo.saida], ['2026-12-17T13:00:00.000Z', '2026-12-21T19:00:00.000Z']);
  });

  test('vale até o check-out ajustado: estendido aceita, sem ajuste recusa', async () => {
    const depois = new Date(SAIDA.getTime() + HORA);
    assert.equal((await opcoes(depois, [])).status, 403);
    const estendido = [{ reserva_id: ID, checkin: null, checkout: '16:00', limite_pessoas: null }];
    assert.equal((await opcoes(depois, estendido)).status, 200);
  });
});

describe('ajustes: pré-check-in', () => {
  const DEZ = [{ reserva_id: ID, checkin: '10:00', checkout: null, limite_pessoas: 7 }];
  const ANTES = new Date('2026-12-01T12:00:00Z');

  test('"ver" devolve o limite e o período ajustados', async () => {
    const m = montar(criarPreCheckin, '/api/pre-checkin', { agora: ANTES, banco: criarBanco({ ajustes: DEZ }) });
    const r = await m.pedir({ token: TOKEN_CADASTRO, acao: 'ver' });
    assert.equal(r.corpo.limitePessoas, 7);
    assert.equal(r.corpo.reserva.entrada, '2026-12-17T13:00:00.000Z');
  });

  test('sem ajuste: 7 pessoas é recusado, e a resposta diz o limite', async () => {
    const m = montar(criarPreCheckin, '/api/pre-checkin', { agora: ANTES });
    const r = await m.pedir(envio(7));
    assert.deepEqual([r.status, r.corpo.campo, r.corpo.limitePessoas], [422, 'hospedes', 6]);
    assert.equal(m.banco.estado.registros.length, 0);
  });

  test('com limite 7: 7 pessoas entram; o id é o do link e as datas são as ajustadas', async () => {
    const m = montar(criarPreCheckin, '/api/pre-checkin', { agora: ANTES, banco: criarBanco({ ajustes: DEZ }) });
    const r = await m.pedir(envio(7));
    assert.deepEqual([r.status, r.corpo.total], [200, 7]);
    const [registro] = m.banco.estado.registros;
    assert.equal(registro.id, ID);
    assert.equal(registro.entrada, '2026-12-17T13:00:00.000Z');
    assert.equal(registro.saida, SAIDA.toISOString());
  });

  test('limite reduzido para 2: a terceira pessoa é recusada', async () => {
    const dois = [{ reserva_id: ID, checkin: null, checkout: null, limite_pessoas: 2 }];
    const m = montar(criarPreCheckin, '/api/pre-checkin', { agora: ANTES, banco: criarBanco({ ajustes: dois }) });
    assert.equal((await m.pedir(envio(3))).status, 422);
    assert.equal((await m.pedir(envio(2))).status, 200);
  });
});

describe('ajustes: painel do anfitrião', () => {
  const AGORA = new Date('2026-12-07T12:00:00Z');
  const painel = (banco = criarBanco()) => montar(criarCadastros, '/api/cadastros', { agora: AGORA, banco });
  const pedido = (extra) => ({ senha: ENV.GATE_ADMIN_SECRET, acao: 'ajustar', reservaId: ID, ...extra });

  test('grava o ajuste (upsert) e leva o período novo ao cadastro já enviado', async () => {
    const m = painel();
    const r = await m.pedir(pedido({ checkin: '10:00', checkout: '', limitePessoas: 10 }));
    assert.deepEqual(r, {
      status: 200,
      corpo: {
        success: true,
        ajuste: { checkin: '10:00', checkout: null, limitePessoas: 10 },
        entrada: '2026-12-17T13:00:00.000Z',
        saida: SAIDA.toISOString(),
      },
    });
    const [{ linha, prefer, busca }] = m.banco.estado.gravados;
    assert.deepEqual(linha, {
      reserva_id: ID,
      checkin: '10:00',
      checkout: null,
      limite_pessoas: 10,
      atualizado_em: AGORA.toISOString(),
    });
    assert.match(prefer, /resolution=merge-duplicates/);
    assert.equal(busca, '?on_conflict=reserva_id');
    assert.deepEqual(m.banco.estado.periodos, [
      { busca: `?id=eq.${ID}`, corpo: { entrada: '2026-12-17T13:00:00.000Z', saida: SAIDA.toISOString() } },
    ]);
  });

  test('o ajuste salvo passa a valer no portão, com o mesmo link', async () => {
    const banco = criarBanco();
    await painel(banco).pedir(pedido({ checkin: '10:00' }));
    const agora = new Date('2026-12-17T13:30:00Z');
    const m = montar(criarPortao, '/api/abrir-portao', { agora, banco });
    const desafio = criarDesafio({ reservaId: ID, agora, segredo: ENV.GATE_LINK_SECRET });
    const r = await m.pedir({ token: TOKEN_PORTAO, desafio, passkey: CELULAR.assinar(desafio), local: { lat: 0.00018, lng: -25, precisao: 12 } });
    assert.equal(r.status, 200);
  });

  test('campos vazios voltam ao padrão', async () => {
    const m = painel();
    const r = await m.pedir(pedido({ checkin: '', checkout: '', limitePessoas: '' }));
    assert.deepEqual(r.corpo.ajuste, { checkin: null, checkout: null, limitePessoas: null });
    assert.equal(r.corpo.entrada, ENTRADA.toISOString());
  });

  test('ajuste inválido: 422 com o campo, sem chegar ao banco', async () => {
    for (const [extra, campo] of [
      [{ checkin: '7h' }, 'checkin'],
      [{ checkout: '24:00' }, 'checkout'],
      [{ limitePessoas: 31 }, 'limitePessoas'],
    ]) {
      const m = painel(criarBanco({ fora: true }));
      const r = await m.pedir(pedido(extra));
      assert.deepEqual([r.status, r.corpo.campo], [422, campo]);
    }
  });

  test('reserva malformada ou senha errada não ajustam nada', async () => {
    const m = painel();
    const ruim = await m.pedir(pedido({ reservaId: 'abc', checkin: '10:00' }));
    assert.deepEqual([ruim.status, ruim.corpo.error], [400, 'pedido_malformado']);
    const semSenha = await m.pedir({ ...pedido({ checkin: '10:00' }), senha: 'senha-errada-de-teste' });
    assert.equal(semSenha.status, 401);
    assert.equal(m.banco.estado.gravados.length, 0);
  });

  test('"listar" devolve os ajustes', async () => {
    const m = painel(criarBanco({ ajustes: [{ reserva_id: ID, checkin: '10:00', checkout: null, limite_pessoas: 10 }] }));
    const r = await m.pedir({ senha: ENV.GATE_ADMIN_SECRET, acao: 'listar' });
    assert.deepEqual(r.corpo.ajustes, [{ reservaId: ID, checkin: '10:00', checkout: null, limitePessoas: 10 }]);
  });

  test('log do ajuste não tem senha nem chave', async () => {
    const m = painel();
    await m.pedir(pedido({ checkin: '10:00', limitePessoas: 10 }));
    const tudo = m.linhas.join('\n');
    assert.match(tudo, /ajustada/);
    for (const proibido of [ENV.GATE_ADMIN_SECRET, ENV.SUPABASE_SERVICE_ROLE_KEY]) assert.ok(!tudo.includes(proibido));
  });
});
