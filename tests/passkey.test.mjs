import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { criarHandler, config, MAXIMO_TENTATIVAS } from '../netlify/functions/passkey.mjs';
import { criarHandler as criarPortao } from '../netlify/functions/abrir-portao.mjs';
import { criarToken } from '../netlify/functions/lib/token.mjs';
import { reservaId, segredoCadastro } from '../netlify/functions/lib/cadastro.mjs';
import { criarAtivacao, VALIDADE_DESAFIO_MS } from '../netlify/functions/lib/webauthn.mjs';
import { criarAutenticador } from './apoio/autenticador.mjs';

// Valores obviamente falsos.
const ENV = Object.freeze({
  GATE_LINK_SECRET: 'segredo-de-teste',
  SUPABASE_URL: 'https://projeto-falso.supabase.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'chave-service-role-falsa',
  TUYA_ACCESS_ID: 'id-de-teste',
  TUYA_ACCESS_SECRET: 'segredo-tuya-de-teste',
  TUYA_DEVICE_ID: 'aparelho-de-teste',
  CASA_LAT: '0.000000',
  CASA_LNG: '-25.000000',
});
const ORIGEM = 'https://cantinho-da-de.netlify.app';
const PERIODO = { entrada: new Date('2026-12-17T17:00:00Z'), saida: new Date('2026-12-21T14:00:00Z') };
const ID = reservaId(PERIODO);
const TOKEN = criarToken(PERIODO, ENV.GATE_LINK_SECRET);
const ANTES = new Date('2026-12-10T12:00:00Z'); // antes do check-in: já dá para ativar
const DURANTE = new Date('2026-12-18T12:00:00Z');
const CPF_A = '52998224725';
const CPF_B = '11144477735';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

// Banco de mentira: só o que as funções usam das tabelas `hospedes` e `passkeys`.
function criarBanco({ fora = false, ajustes = [] } = {}) {
  const hospedes = [
    { reserva_id: ID, ordem: 1, nome: 'Maria de Teste', cpf: CPF_A },
    { reserva_id: ID, ordem: 2, nome: 'João de Teste', cpf: CPF_B },
  ];
  const passkeys = [];
  const usadas = new Set();
  const tentativas = [];
  const filtro = (parametros, nome) => parametros.get(nome)?.replace(/^eq\./, '');

  const fetch = async (endereco, init) => {
    const url = new URL(endereco);
    if (!String(endereco).startsWith(ENV.SUPABASE_URL)) {
      // Tuya: aceita tudo (token, liga, desliga).
      return String(endereco).includes('/token')
        ? json({ success: true, result: { access_token: 'token-de-teste', expire_time: 7200 } })
        : json({ success: true, result: true });
    }
    if (fora) throw new TypeError('fetch failed');
    const tabela = url.pathname.split('/').pop();
    const q = url.searchParams;

    if (tabela === 'ajustes_reserva') return json(ajustes);
    if (tabela === 'hospedes') {
      return json(
        hospedes.filter(
          (h) => h.reserva_id === filtro(q, 'reserva_id') && (!q.has('cpf') || h.cpf === filtro(q, 'cpf')),
        ),
      );
    }
    if (tabela === 'ativacoes_usadas') {
      const { codigo } = JSON.parse(init.body);
      if (usadas.has(codigo)) return json({ code: '23505' }, 409);
      usadas.add(codigo);
      return new Response(null, { status: 201 });
    }
    if (tabela === 'passkey_tentativas' && init.method === 'POST') {
      tentativas.push(JSON.parse(init.body).reserva_id);
      return new Response(null, { status: 201 });
    }
    if (tabela === 'passkey_tentativas') {
      return json(tentativas.filter((r) => r === filtro(q, 'reserva_id')).slice(0, Number(q.get('limit'))).map(() => ({ id: 1 })));
    }
    if (tabela === 'passkeys' && init.method === 'GET') {
      return json(
        passkeys.filter(
          (k) =>
            k.reserva_id === filtro(q, 'reserva_id') &&
            (!q.has('credencial_id') || k.credencial_id === filtro(q, 'credencial_id')) &&
            (!q.has('cpf') || k.cpf === filtro(q, 'cpf')),
        ),
      );
    }
    if (tabela === 'passkeys' && init.method === 'POST') {
      const nova = JSON.parse(init.body);
      const repetida = passkeys.some(
        (k) =>
          k.credencial_id === nova.credencial_id ||
          (nova.ativacao && k.ativacao === nova.ativacao) ||
          (nova.cpf && k.reserva_id === nova.reserva_id && k.cpf === nova.cpf),
      );
      if (repetida) return json({ code: '23505', message: 'duplicate key' }, 409);
      passkeys.push(nova);
      return new Response(null, { status: 201 });
    }
    if (tabela === 'passkeys' && init.method === 'PATCH') return new Response(null, { status: 204 });
    throw new Error(`pedido inesperado: ${init.method} ${url.pathname}`);
  };
  return { fetch, passkeys, tentativas };
}

function montar({ env = ENV, agora = ANTES, banco = criarBanco() } = {}) {
  const linhas = [];
  const anotar = (...a) => linhas.push(a.join(' '));
  const log = { info: anotar, error: anotar, warn: anotar };
  const relogio = { agora };
  const opcoes = { env, fetch: banco.fetch, agora: () => relogio.agora, log };
  const passkey = criarHandler(opcoes);
  const portao = criarPortao({ ...opcoes, esperar: async () => {} });

  const chamar = async (handler, caminho, corpo, method = 'POST') => {
    const res = await handler(
      new Request(`${ORIGEM}${caminho}`, {
        method,
        ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) } : {}),
      }),
    );
    return { status: res.status, corpo: await res.json() };
  };
  return {
    banco,
    linhas,
    relogio,
    pedir: (corpo, method) => chamar(passkey, '/api/passkey', { token: TOKEN, ...corpo }, method),
    abrir: (corpo) => chamar(portao, '/api/abrir-portao', { token: TOKEN, local: { lat: 0.00018, lng: -25, precisao: 12 }, ...corpo }),
  };
}

const semSegredos = (linhas) => {
  const tudo = linhas.join('\n');
  for (const proibido of [ENV.SUPABASE_SERVICE_ROLE_KEY, ENV.GATE_LINK_SECRET, CPF_A, CPF_B, 'Maria', TOKEN]) {
    assert.ok(!tudo.includes(proibido), `log contém "${proibido}"`);
  }
};

// Ativa um celular como hóspede e devolve o resultado do registro.
async function ativar(m, celular, { cpf = CPF_A, ...extras } = {}) {
  const { corpo } = await m.pedir({ acao: 'opcoes' });
  return m.pedir({ acao: 'registrar', desafio: corpo.desafio, credencial: celular.registrar(corpo.desafio), cpf, ...extras });
}

describe('passkey: recusas antes do banco', () => {
  test('rota e limite por IP', () => {
    assert.equal(config.path, '/api/passkey');
    assert.deepEqual(config.rateLimit.aggregateBy, ['ip', 'domain']);
    assert.ok(config.rateLimit.windowLimit <= 20);
  });

  test('405 para GET', async () => {
    const r = await montar().pedir({}, 'GET');
    assert.deepEqual([r.status, r.corpo.error], [405, 'metodo_nao_permitido']);
  });

  test('token ruim, de outro tipo ou vencido não chega ao banco', async () => {
    const casos = [
      [{ token: 'lixo' }, ANTES, 400, 'token_malformado'],
      [{ token: 42 }, ANTES, 400, 'token_malformado'],
      [{ token: criarToken(PERIODO, 'outro-segredo') }, ANTES, 401, 'token_invalido'],
      // O link do cadastro não serve para ativar o Face ID do portão.
      [{ token: criarToken(PERIODO, segredoCadastro(ENV.GATE_LINK_SECRET)) }, ANTES, 401, 'token_invalido'],
      // Mais de 24 h depois do check-out: nem consulta o ajuste.
      [{}, new Date('2026-12-22T14:00:01Z'), 403, 'fora_do_periodo'],
    ];
    for (const [corpo, agora, status, erro] of casos) {
      const m = montar({ agora, banco: criarBanco({ fora: true }) });
      const r = await m.pedir({ acao: 'opcoes', ...corpo });
      assert.deepEqual([r.status, r.corpo.error], [status, erro]);
    }
  });

  test('ação desconhecida: 400', async () => {
    const r = await montar().pedir({ acao: 'abrir' });
    assert.deepEqual([r.status, r.corpo.error], [400, 'acao_invalida']);
  });

  test('sem banco configurado: 503; sem segredo: 500', async () => {
    const semBanco = await montar({ env: { ...ENV, SUPABASE_URL: '' } }).pedir({ acao: 'opcoes' });
    assert.deepEqual([semBanco.status, semBanco.corpo.error], [503, 'biometria_indisponivel']);
    const semSegredo = await montar({ env: { ...ENV, GATE_LINK_SECRET: '' } }).pedir({ acao: 'opcoes' });
    assert.deepEqual([semSegredo.status, semSegredo.corpo.error], [500, 'configuracao_ausente']);
  });

  test('banco fora do ar: 502, sem vazar nada no log', async () => {
    const m = montar({ banco: criarBanco({ fora: true }) });
    const r = await m.pedir({ acao: 'opcoes' });
    assert.deepEqual([r.status, r.corpo.error], [502, 'falha_na_biometria']);
    semSegredos(m.linhas);
  });
});

describe('passkey: opcoes', () => {
  test('devolve desafio, domínio e só a contagem: nenhum nome, nenhum CPF', async () => {
    const r = await montar().pedir({ acao: 'opcoes' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.rpId, 'cantinho-da-de.netlify.app');
    assert.equal(typeof r.corpo.desafio, 'string');
    assert.deepEqual(r.corpo.credenciais, []);
    assert.deepEqual([r.corpo.cadastrados, r.corpo.ativados], [2, 0]);
    assert.equal(r.corpo.pessoas, undefined);
    assert.equal(r.corpo.convite, null);
    for (const proibido of [CPF_A, CPF_B, 'Maria', 'João']) {
      assert.ok(!JSON.stringify(r.corpo).includes(proibido), proibido);
    }
  });

  test('depois de ativar, conta quem já ativou e mostra a credencial', async () => {
    const m = montar();
    const celular = criarAutenticador({ origem: ORIGEM });
    await ativar(m, celular);
    const r = await m.pedir({ acao: 'opcoes' });
    assert.deepEqual(r.corpo.credenciais, [celular.id]);
    assert.deepEqual([r.corpo.cadastrados, r.corpo.ativados], [2, 1]);
  });

  test('diz se o convite do anfitrião vale', async () => {
    const m = montar();
    const bom = criarAtivacao({ reservaId: ID, rotulo: 'Tia Ana', agora: ANTES, segredo: ENV.GATE_LINK_SECRET });
    const deOutra = criarAtivacao({ reservaId: '1-2', rotulo: 'Tia Ana', agora: ANTES, segredo: ENV.GATE_LINK_SECRET });
    assert.deepEqual((await m.pedir({ acao: 'opcoes', ativacao: bom })).corpo.convite, { valido: true, nome: 'Tia Ana' });
    assert.deepEqual((await m.pedir({ acao: 'opcoes', ativacao: deOutra })).corpo.convite, { valido: false, nome: '' });
  });
});

describe('passkey: registrar como hóspede (nome + CPF)', () => {
  test('ativa o celular e grava só a chave pública', async () => {
    const m = montar();
    const celular = criarAutenticador({ origem: ORIGEM });
    const r = await ativar(m, celular, { cpf: '529.982.247-25' });
    assert.deepEqual(r, { status: 200, corpo: { success: true, credencialId: celular.id } });
    assert.deepEqual(m.banco.passkeys, [
      {
        reserva_id: ID,
        cpf: CPF_A,
        ativacao: null,
        rotulo: 'Maria de Teste',
        credencial_id: celular.id,
        chave_publica: celular.chavePublica,
        algoritmo: -7,
      },
    ]);
    semSegredos(m.linhas);
  });

  test('CPF que não é de ninguém da reserva, incompleto ou ausente: 403 igual', async () => {
    const casos = [
      { cpf: '39053344705' }, // CPF válido, mas de ninguém desta reserva
      { cpf: '123' },
      { cpf: '11111111111' }, // dígito verificador errado
      { cpf: null },
    ];
    for (const caso of casos) {
      const m = montar();
      const r = await ativar(m, criarAutenticador({ origem: ORIGEM }), caso);
      assert.deepEqual([r.status, r.corpo.error], [403, 'cpf_nao_confere'], JSON.stringify(caso));
      assert.equal(m.banco.passkeys.length, 0);
      semSegredos(m.linhas);
    }
  });

  test('5 CPFs errados travam a ativação por CPF da reserva, até para o CPF certo', async () => {
    const m = montar();
    for (let i = 0; i < MAXIMO_TENTATIVAS; i += 1) {
      const r = await ativar(m, criarAutenticador({ origem: ORIGEM }), { cpf: '39053344705' });
      assert.equal(r.corpo.error, 'cpf_nao_confere');
    }
    assert.equal(m.banco.tentativas.length, MAXIMO_TENTATIVAS);
    const travado = await ativar(m, criarAutenticador({ origem: ORIGEM }));
    assert.deepEqual([travado.status, travado.corpo.error], [429, 'ativacao_bloqueada']);
    assert.equal(m.banco.passkeys.length, 0);
    // O convite do anfitrião não depende de CPF e continua funcionando.
    const { corpo } = await m.pedir({ acao: 'opcoes' });
    const celular = criarAutenticador({ origem: ORIGEM });
    const ativacao = criarAtivacao({ reservaId: ID, rotulo: 'Tia Ana', agora: ANTES, segredo: ENV.GATE_LINK_SECRET });
    const comConvite = await m.pedir({ acao: 'registrar', desafio: corpo.desafio, credencial: celular.registrar(corpo.desafio), ativacao });
    assert.equal(comConvite.status, 200);
  });

  test('celular inválido é recusado igual com CPF certo ou errado (não revela o CPF)', async () => {
    for (const cpf of [CPF_A, '39053344705']) {
      const m = montar();
      const { corpo } = await m.pedir({ acao: 'opcoes' });
      const r = await m.pedir({ acao: 'registrar', desafio: corpo.desafio, credencial: { id: 'lixo' }, cpf });
      assert.deepEqual([r.status, r.corpo.error], [400, 'biometria_invalida']);
      assert.equal(m.banco.tentativas.length, 0);
    }
  });

  test('um celular por pessoa: a segunda ativação é recusada', async () => {
    const m = montar();
    assert.equal((await ativar(m, criarAutenticador({ origem: ORIGEM }))).status, 200);
    const r = await ativar(m, criarAutenticador({ origem: ORIGEM }));
    assert.deepEqual([r.status, r.corpo.error], [409, 'ja_ativado']);
    assert.equal(m.banco.passkeys.length, 1);
  });

  test('cada pessoa da lista ativa o seu', async () => {
    const m = montar();
    assert.equal((await ativar(m, criarAutenticador({ origem: ORIGEM }))).status, 200);
    assert.equal((await ativar(m, criarAutenticador({ origem: ORIGEM }), { cpf: CPF_B })).status, 200);
    assert.deepEqual(m.banco.passkeys.map((k) => k.rotulo), ['Maria de Teste', 'João de Teste']);
  });

  test('desafio vencido ou inventado: 400 desafio_invalido', async () => {
    const m = montar();
    const celular = criarAutenticador({ origem: ORIGEM });
    const { corpo } = await m.pedir({ acao: 'opcoes' });
    const pedido = { acao: 'registrar', desafio: corpo.desafio, credencial: celular.registrar(corpo.desafio), cpf: CPF_A };

    const inventado = await m.pedir({ ...pedido, desafio: 'abc.def' });
    assert.deepEqual([inventado.status, inventado.corpo.error], [400, 'desafio_invalido']);

    m.relogio.agora = new Date(ANTES.getTime() + VALIDADE_DESAFIO_MS + 1000);
    const vencido = await m.pedir(pedido);
    assert.deepEqual([vencido.status, vencido.corpo.error], [400, 'desafio_invalido']);
    assert.equal(m.banco.passkeys.length, 0);
  });

  test('registro sem biometria ou feito em outro site: 400 biometria_invalida', async () => {
    for (const mudar of [{ autenticador: { bits: 0x01 } }, { cliente: { origin: 'https://falso.example' } }]) {
      const m = montar();
      const celular = criarAutenticador({ origem: ORIGEM });
      const { corpo } = await m.pedir({ acao: 'opcoes' });
      const r = await m.pedir({
        acao: 'registrar',
        desafio: corpo.desafio,
        credencial: celular.registrar(corpo.desafio, mudar),
        cpf: CPF_A,
      });
      assert.deepEqual([r.status, r.corpo.error], [400, 'biometria_invalida']);
      assert.equal(m.banco.passkeys.length, 0);
    }
  });
});

describe('passkey: identificar pelo CPF', () => {
  test('CPF de alguém da reserva devolve o nome dessa pessoa, com ou sem pontuação', async () => {
    const m = montar();
    for (const cpf of [CPF_B, `${CPF_B.slice(0, 3)}.${CPF_B.slice(3, 6)}.${CPF_B.slice(6, 9)}-${CPF_B.slice(9)}`]) {
      const r = await m.pedir({ acao: 'identificar', cpf });
      assert.deepEqual([r.status, r.corpo], [200, { success: true, nome: 'João de Teste', ativado: false }]);
    }
    assert.equal(m.banco.tentativas.length, 0);
  });

  test('avisa quando a pessoa já tem celular ativado', async () => {
    const m = montar();
    await ativar(m, criarAutenticador({ origem: ORIGEM }));
    const r = await m.pedir({ acao: 'identificar', cpf: CPF_A });
    assert.deepEqual([r.corpo.nome, r.corpo.ativado], ['Maria de Teste', true]);
  });

  test('CPF de quem não está na reserva: 403, sem nome, e conta na trava', async () => {
    const m = montar();
    const r = await m.pedir({ acao: 'identificar', cpf: '39053344705' });
    assert.deepEqual([r.status, r.corpo], [403, { success: false, error: 'cpf_nao_confere' }]);
    assert.equal(m.banco.tentativas.length, 1);
    semSegredos(m.linhas);
  });

  test('CPF com erro de digitação é recusado sem gastar tentativa', async () => {
    const m = montar();
    for (const cpf of ['123', '11111111111', null, 52998224725]) {
      const r = await m.pedir({ acao: 'identificar', cpf });
      assert.deepEqual([r.status, r.corpo.error], [403, 'cpf_nao_confere'], String(cpf));
    }
    assert.equal(m.banco.tentativas.length, 0);
  });

  test('5 CPFs de fora travam também a identificação, até para o CPF certo', async () => {
    const m = montar();
    for (let i = 0; i < MAXIMO_TENTATIVAS; i += 1) await m.pedir({ acao: 'identificar', cpf: '39053344705' });
    const r = await m.pedir({ acao: 'identificar', cpf: CPF_A });
    assert.deepEqual([r.status, r.corpo.error], [429, 'ativacao_bloqueada']);
  });
});

describe('passkey: registrar com convite do anfitrião (família)', () => {
  const convite = (agora = ANTES) =>
    criarAtivacao({ reservaId: ID, rotulo: 'Tia Ana', agora, segredo: ENV.GATE_LINK_SECRET });

  async function ativarComConvite(m, celular, ativacao) {
    const { corpo } = await m.pedir({ acao: 'opcoes' });
    return m.pedir({ acao: 'registrar', desafio: corpo.desafio, credencial: celular.registrar(corpo.desafio), ativacao });
  }

  test('ativa sem CPF e guarda o nome dado pelo anfitrião', async () => {
    const m = montar();
    const r = await ativarComConvite(m, criarAutenticador({ origem: ORIGEM }), convite());
    assert.equal(r.status, 200);
    const [gravada] = m.banco.passkeys;
    assert.equal(gravada.cpf, null);
    assert.equal(gravada.rotulo, 'Tia Ana');
    assert.match(gravada.ativacao, /^[A-Za-z0-9_-]{16,64}$/);
  });

  test('o mesmo convite não ativa um segundo celular', async () => {
    const m = montar();
    const ativacao = convite();
    assert.equal((await ativarComConvite(m, criarAutenticador({ origem: ORIGEM }), ativacao)).status, 200);
    const r = await ativarComConvite(m, criarAutenticador({ origem: ORIGEM }), ativacao);
    assert.deepEqual([r.status, r.corpo.error], [409, 'ja_ativado']);
    assert.equal(m.banco.passkeys.length, 1);
  });

  test('convite usado não volta a valer depois que o anfitrião remove o celular', async () => {
    const m = montar();
    const ativacao = convite();
    assert.equal((await ativarComConvite(m, criarAutenticador({ origem: ORIGEM }), ativacao)).status, 200);
    m.banco.passkeys.length = 0; // "Liberar novo aparelho"
    const r = await ativarComConvite(m, criarAutenticador({ origem: ORIGEM }), ativacao);
    assert.deepEqual([r.status, r.corpo.error], [409, 'ja_ativado']);
    assert.equal(m.banco.passkeys.length, 0);
  });

  test('convite adulterado, de outra reserva ou vencido: 403 ativacao_invalida', async () => {
    const deOutra = criarAtivacao({ reservaId: '1-2', rotulo: 'Tia', agora: ANTES, segredo: ENV.GATE_LINK_SECRET });
    const vencido = convite(new Date('2026-11-01T12:00:00Z'));
    for (const ativacao of [deOutra, vencido, 'abc.def', `${convite()}x`]) {
      const m = montar();
      const r = await ativarComConvite(m, criarAutenticador({ origem: ORIGEM }), ativacao);
      assert.deepEqual([r.status, r.corpo.error], [403, 'ativacao_invalida']);
      assert.equal(m.banco.passkeys.length, 0);
    }
  });
});

describe('ativar e abrir o portão, de ponta a ponta', () => {
  test('só o celular ativado abre; o link sozinho e outro celular não abrem', async () => {
    const m = montar();
    const celular = criarAutenticador({ origem: ORIGEM });
    assert.equal((await ativar(m, celular)).status, 200);

    m.relogio.agora = DURANTE;
    const { corpo } = await m.pedir({ acao: 'opcoes' });

    const soLink = await m.abrir({});
    assert.deepEqual([soLink.status, soLink.corpo.error], [401, 'biometria_necessaria']);

    const intruso = criarAutenticador({ origem: ORIGEM });
    const alheio = await m.abrir({ desafio: corpo.desafio, passkey: intruso.assinar(corpo.desafio) });
    assert.deepEqual([alheio.status, alheio.corpo.error], [401, 'celular_nao_ativado']);

    const certo = await m.abrir({ desafio: corpo.desafio, passkey: celular.assinar(corpo.desafio) });
    assert.deepEqual(certo, { status: 200, corpo: { success: true } });
  });

  test('ativado antes do check-in, mas o portão só abre dentro da estadia', async () => {
    const m = montar();
    const celular = criarAutenticador({ origem: ORIGEM });
    await ativar(m, celular);
    const { corpo } = await m.pedir({ acao: 'opcoes' });
    const cedo = await m.abrir({ desafio: corpo.desafio, passkey: celular.assinar(corpo.desafio) });
    assert.deepEqual([cedo.status, cedo.corpo.error], [403, 'fora_do_periodo']);
  });
});
