import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { montarBase, situacaoDaEstadia } from '../netlify/functions/lib/base.mjs';
import { criarHandler as criarCadastros } from '../netlify/functions/cadastros.mjs';

const CPF_A = '52998224725';
const CPF_B = '11144477735';
const AGORA = new Date('2026-12-18T12:00:00Z');

const reserva = (reservaId, entrada, saida, pessoas, ocasiao = '') => ({ reservaId, entrada, saida, ocasiao, pessoas });
const pessoa = (nome, cpf, extras = {}) => ({
  nome,
  cpf,
  responsavel: false,
  whatsapp: '',
  email: '',
  aceitaOfertas: false,
  ...extras,
});

const PASSADA = reserva('1-2', '2026-10-10T17:00:00.000Z', '2026-10-12T14:00:00.000Z', [
  pessoa('Maria de Teste', CPF_A, { responsavel: true, whatsapp: '61999990000', email: 'maria@exemplo.invalid', aceitaOfertas: true }),
  pessoa('João de Teste', CPF_B),
], 'Aniversário');
const EM_CASA = reserva('3-4', '2026-12-17T17:00:00.000Z', '2026-12-21T14:00:00.000Z', [
  pessoa('Maria Teste Silva', CPF_A, { responsavel: true }),
]);

describe('base de hóspedes: montarBase', () => {
  test('situação da estadia: futura, em casa e passou', () => {
    const estadia = { entrada: '2026-12-17T17:00:00.000Z', saida: '2026-12-21T14:00:00.000Z' };
    assert.equal(situacaoDaEstadia(estadia, new Date('2026-12-17T16:59:00Z')), 'futura');
    assert.equal(situacaoDaEstadia(estadia, new Date('2026-12-17T17:00:00Z')), 'em_casa');
    assert.equal(situacaoDaEstadia(estadia, new Date('2026-12-21T14:00:00Z')), 'passou');
  });

  test('a mesma pessoa em duas estadias vira uma linha, com o histórico', () => {
    const base = montarBase([PASSADA, EM_CASA], AGORA);
    assert.equal(base.length, 2);

    const maria = base.find((p) => p.cpf === CPF_A);
    assert.equal(maria.nome, 'Maria Teste Silva'); // o nome mais recente
    assert.equal(maria.situacao, 'em_casa');
    assert.deepEqual(maria.estadias.map((e) => e.reservaId), ['3-4', '1-2']);
    assert.deepEqual(maria.estadias[1], {
      reservaId: '1-2',
      entrada: PASSADA.entrada,
      saida: PASSADA.saida,
      ocasiao: 'Aniversário',
      pessoas: 2,
      responsavel: true,
    });
  });

  test('contato vem da estadia mais recente que o tem; o consentimento, só da mais recente', () => {
    const maria = montarBase([PASSADA, EM_CASA], AGORA).find((p) => p.cpf === CPF_A);
    assert.equal(maria.whatsapp, '61999990000');
    assert.equal(maria.email, 'maria@exemplo.invalid');
    // Aceitou em outubro, não marcou em dezembro: vale o de dezembro.
    assert.equal(maria.aceitaOfertas, false);
  });

  test('ordem: quem está em casa, quem vai chegar, depois quem já passou', () => {
    const futura = reserva('5-6', '2027-01-05T17:00:00.000Z', '2027-01-07T14:00:00.000Z', [pessoa('Ana de Teste', '39053344705')]);
    const base = montarBase([PASSADA, futura, EM_CASA], AGORA);
    assert.deepEqual(base.map((p) => p.situacao), ['em_casa', 'futura', 'passou']);
    assert.deepEqual(base.map((p) => p.nome), ['Maria Teste Silva', 'Ana de Teste', 'João de Teste']);
  });

  test('entrada vazia ou malformada não quebra', () => {
    assert.deepEqual(montarBase([], AGORA), []);
    assert.deepEqual(montarBase(null, AGORA), []);
    assert.deepEqual(montarBase([{ reservaId: '1-2', entrada: 'x', saida: 'y' }, reserva('1-2', PASSADA.entrada, PASSADA.saida, [{ nome: 'Sem CPF' }, null])], AGORA), []);
  });

  test('não altera a lista recebida', () => {
    const copia = JSON.stringify([PASSADA, EM_CASA]);
    montarBase([PASSADA, EM_CASA], AGORA);
    assert.equal(JSON.stringify([PASSADA, EM_CASA]), copia);
  });
});

describe('cadastros: ação "base"', () => {
  const ENV = Object.freeze({
    GATE_ADMIN_SECRET: 'senha-de-teste-bem-comprida',
    SUPABASE_URL: 'https://banco-de-teste.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave-de-teste-nao-e-real',
  });
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

  function montar(respostas) {
    const chamadas = [];
    const fila = [...respostas];
    const fetch = async (url) => {
      chamadas.push(String(url));
      return fila.shift()();
    };
    const linhas = [];
    const anotar = (...a) => linhas.push(a.join(' '));
    const handler = criarCadastros({ env: ENV, fetch, agora: () => AGORA, log: { info: anotar, warn: anotar, error: anotar } });
    const pedir = async (corpo) => {
      const res = await handler(
        new Request('https://cantinho-teste.invalid/api/cadastros', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(corpo),
        }),
      );
      return { status: res.status, corpo: await res.json() };
    };
    return { pedir, chamadas, linhas };
  }

  const LINHA = {
    id: '1796662800-1797256800',
    entrada: '2026-12-17T17:00:00+00:00',
    saida: '2026-12-21T14:00:00+00:00',
    chegada: '',
    placa: '',
    ocasiao: 'Família',
    enviado_em: '2026-12-01T12:00:00+00:00',
    hospedes: [{ nome: 'Maria de Teste', cpf: CPF_A, responsavel: true, ordem: 1, whatsapp: '61999990000', email: null, aceita_ofertas: true }],
  };

  test('devolve uma pessoa por CPF, buscando todas as reservas', async () => {
    const m = montar([() => json([LINHA])]);
    const r = await m.pedir({ senha: ENV.GATE_ADMIN_SECRET, acao: 'base' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.hospedes.length, 1);
    assert.deepEqual(
      [r.corpo.hospedes[0].nome, r.corpo.hospedes[0].situacao, r.corpo.hospedes[0].aceitaOfertas, r.corpo.hospedes[0].estadias.length],
      ['Maria de Teste', 'em_casa', true, 1],
    );
    assert.equal(m.chamadas.length, 1);
    assert.match(decodeURIComponent(m.chamadas[0]), /saida=gte\.1970-01-01/);
    const log = m.linhas.join('\n');
    for (const proibido of [CPF_A, 'Maria', ENV.GATE_ADMIN_SECRET, ENV.SUPABASE_SERVICE_ROLE_KEY]) {
      assert.ok(!log.includes(proibido), `log contém "${proibido}"`);
    }
  });

  test('senha errada não chega ao banco', async () => {
    const m = montar([]);
    const r = await m.pedir({ senha: 'senha-errada-mas-comprida', acao: 'base' });
    assert.deepEqual([r.status, r.corpo.error, m.chamadas.length], [401, 'senha_invalida', 0]);
  });

  test('banco fora do ar: 502, sem vazar detalhe', async () => {
    const m = montar([() => json({ message: 'boom' }, 500)]);
    const r = await m.pedir({ senha: ENV.GATE_ADMIN_SECRET, acao: 'base' });
    assert.deepEqual([r.status, r.corpo.error], [502, 'falha_no_cadastro']);
  });
});
