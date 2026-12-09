import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { criarHandler as criarPreCheckin, config as configPreCheckin } from '../netlify/functions/pre-checkin.mjs';
import { criarHandler as criarCadastros, config as configCadastros } from '../netlify/functions/cadastros.mjs';
import { criarHandler as criarPortao } from '../netlify/functions/abrir-portao.mjs';
import { criarToken } from '../netlify/functions/lib/token.mjs';
import { reservaId, segredoCadastro } from '../netlify/functions/lib/cadastro.mjs';
import { lerAtivacao } from '../netlify/functions/lib/webauthn.mjs';
import { criarClienteSupabase, problemaDoSupabase, SupabaseErro } from '../netlify/functions/lib/supabase.mjs';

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
const ENTRADA = new Date('2026-12-17T17:00:00Z');
const SAIDA = new Date('2026-12-21T14:00:00Z');
const ANTES = new Date('2026-12-01T12:00:00Z'); // antes do check-in: o cadastro já vale
const PERIODO = { entrada: ENTRADA, saida: SAIDA };
const ID = reservaId(PERIODO);
const TOKEN_CADASTRO = criarToken(PERIODO, segredoCadastro(ENV.GATE_LINK_SECRET));
const TOKEN_PORTAO = criarToken(PERIODO, ENV.GATE_LINK_SECRET);
const CPF_A = '52998224725';
const CPF_B = '11144477735';

const ENVIO = Object.freeze({
  token: TOKEN_CADASTRO,
  acao: 'enviar',
  responsavel: { nome: 'Maria  de Teste', cpf: '529.982.247-25', whatsapp: '(61) 99999-0000', email: 'Maria@Exemplo.invalid' },
  hospedes: [{ nome: 'João de Teste', cpf: CPF_B }],
  chegada: '15:30',
  placa: 'abc1d23',
  ocasiao: '',
  aceitaOfertas: true,
  aceitaTermos: true,
});

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

// `chamadas` não conta a consulta ao ajuste da reserva (respondida à parte por `ajustes`).
function montar(criar, { env = ENV, respostas = [], agora = ANTES, ajustes = [] } = {}) {
  const chamadas = [];
  const consultasDeAjuste = [];
  const fila = [...respostas];
  const fetch = async (url, init) => {
    if (init.method === 'GET' && new URL(url).pathname.endsWith('/ajustes_reserva') && ajustes !== 'na-fila') {
      consultasDeAjuste.push(String(url));
      return json(ajustes);
    }
    chamadas.push({ url: String(url), init });
    const r = fila.shift();
    if (!r) throw new Error('rede inesperada');
    return r();
  };
  const linhas = [];
  const anotar = (...a) => linhas.push(a.join(' '));
  const log = { info: anotar, error: anotar, warn: anotar };
  return { handler: criar({ env, fetch, agora: () => agora, log }), chamadas, linhas, consultasDeAjuste };
}

async function pedir(handler, caminho, corpo, method = 'POST') {
  const req = new Request(`https://cantinho-teste.invalid${caminho}`, {
    method,
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) } : {}),
  });
  const res = await handler(req);
  return { status: res.status, corpo: await res.json() };
}

const semSegredos = (linhas) => {
  const tudo = linhas.join('\n');
  for (const proibido of [ENV.SUPABASE_SERVICE_ROLE_KEY, ENV.GATE_ADMIN_SECRET, CPF_A, CPF_B, 'Maria', 'exemplo.invalid']) {
    assert.ok(!tudo.includes(proibido), `log contém "${proibido}"`);
  }
};

describe('pre-checkin: recusas antes do banco', () => {
  test('rota e limite por IP', () => {
    assert.equal(configPreCheckin.path, '/api/pre-checkin');
    assert.equal(configPreCheckin.rateLimit.windowLimit, 10);
  });

  test('405 fora de POST', async () => {
    const { handler, chamadas } = montar(criarPreCheckin);
    const r = await pedir(handler, '/api/pre-checkin', null, 'GET');
    assert.deepEqual([r.status, r.corpo.error, chamadas.length], [405, 'metodo_nao_permitido', 0]);
  });

  test('500 sem GATE_LINK_SECRET', async () => {
    const { handler } = montar(criarPreCheckin, { env: { ...ENV, GATE_LINK_SECRET: '' } });
    const r = await pedir(handler, '/api/pre-checkin', { token: TOKEN_CADASTRO, acao: 'ver' });
    assert.deepEqual([r.status, r.corpo.error], [500, 'configuracao_ausente']);
  });

  test('token ausente, de outro segredo ou vencido nunca chega ao banco', async () => {
    const casos = [
      [{ acao: 'ver' }, ANTES, 400, 'token_malformado'],
      [{ token: 'abc', acao: 'ver' }, ANTES, 400, 'token_malformado'],
      [{ token: TOKEN_PORTAO, acao: 'ver' }, ANTES, 401, 'token_invalido'],
      [{ token: TOKEN_CADASTRO, acao: 'ver' }, new Date(SAIDA.getTime() + 25 * 60 * 60 * 1000), 403, 'fora_do_periodo'],
      [{ token: TOKEN_CADASTRO, acao: 'espiar' }, ANTES, 400, 'acao_invalida'],
    ];
    for (const [corpo, agora, status, erro] of casos) {
      const { handler, chamadas } = montar(criarPreCheckin, { agora });
      const r = await pedir(handler, '/api/pre-checkin', corpo);
      assert.deepEqual([r.status, r.corpo.error, chamadas.length], [status, erro, 0]);
    }
  });

  test('token do cadastro não abre o portão', async () => {
    const { handler, chamadas } = montar(criarPortao, { agora: new Date('2026-12-18T12:00:00Z') });
    const r = await pedir(handler, '/api/abrir-portao', { token: TOKEN_CADASTRO });
    assert.deepEqual([r.status, r.corpo.error, chamadas.length], [401, 'token_invalido', 0]);
  });

  test('503 sem Supabase configurado', async () => {
    const { handler, chamadas } = montar(criarPreCheckin, { env: { ...ENV, SUPABASE_SERVICE_ROLE_KEY: '' } });
    const r = await pedir(handler, '/api/pre-checkin', { token: TOKEN_CADASTRO, acao: 'ver' });
    assert.deepEqual([r.status, r.corpo.error, chamadas.length], [503, 'cadastro_indisponivel', 0]);
  });

  test('422 aponta o campo e não grava', async () => {
    const casos = [
      [{ responsavel: { ...ENVIO.responsavel, cpf: '111.111.111-11' } }, 'responsavel.cpf'],
      [{ hospedes: [{ nome: 'João', cpf: CPF_B }] }, 'hospedes.0.nome'],
      [{ hospedes: [{ nome: 'João de Teste', cpf: CPF_A }] }, 'hospedes.0.cpf'],
      [{ hospedes: Array.from({ length: 30 }, () => ENVIO.hospedes[0]) }, 'hospedes'],
      [{ aceitaTermos: false }, 'aceitaTermos'],
    ];
    for (const [troca, campo] of casos) {
      const { handler, chamadas } = montar(criarPreCheckin);
      const r = await pedir(handler, '/api/pre-checkin', { ...ENVIO, ...troca });
      assert.deepEqual([r.status, r.corpo, chamadas.length], [422, { success: false, error: 'dados_invalidos', campo }, 0]);
    }
  });
});

describe('pre-checkin: com o banco', () => {
  test('"ver" devolve só período e nomes, em ordem', async () => {
    const linha = {
      id: ID,
      hospedes: [
        { nome: 'João de Teste', responsavel: false, ordem: 2, cpf: CPF_B },
        { nome: 'Maria de Teste', responsavel: true, ordem: 1, cpf: CPF_A, whatsapp: '61999990000' },
      ],
    };
    const { handler, chamadas } = montar(criarPreCheckin, { respostas: [() => json([linha])] });
    const r = await pedir(handler, '/api/pre-checkin', { token: TOKEN_CADASTRO, acao: 'ver' });
    assert.deepEqual(r, {
      status: 200,
      corpo: {
        success: true,
        reserva: { entrada: ENTRADA.toISOString(), saida: SAIDA.toISOString() },
        limitePessoas: 6,
        enviado: true,
        nomes: ['Maria de Teste', 'João de Teste'],
        guia: `/#portao=${TOKEN_PORTAO}`,
      },
    });
    const url = new URL(chamadas[0].url);
    assert.equal(url.searchParams.get('id'), `eq.${ID}`);
    assert.ok(!url.searchParams.get('select').includes('cpf'), 'a consulta do hóspede não pede CPF');
    assert.equal(chamadas[0].init.headers.authorization, `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`);
  });

  test('"ver" sem cadastro: enviado false', async () => {
    const { handler } = montar(criarPreCheckin, { respostas: [() => json([])] });
    const r = await pedir(handler, '/api/pre-checkin', { token: TOKEN_CADASTRO, acao: 'ver' });
    assert.deepEqual([r.corpo.enviado, r.corpo.nomes], [false, []]);
    assert.ok(!('guia' in r.corpo), 'sem cadastro enviado, o link do portão não sai');
  });

  test('"enviar" grava normalizado numa chamada só e não põe dado pessoal no log', async () => {
    const { handler, chamadas, linhas } = montar(criarPreCheckin, { respostas: [() => json(2)] });
    const r = await pedir(handler, '/api/pre-checkin', ENVIO);
    assert.deepEqual(r, { status: 200, corpo: { success: true, total: 2, guia: `/#portao=${TOKEN_PORTAO}` } });
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].url, `${ENV.SUPABASE_URL}/rest/v1/rpc/registrar_pre_checkin`);
    const { p } = JSON.parse(chamadas[0].init.body);
    assert.equal(p.id, ID);
    assert.equal(p.placa, 'ABC1D23');
    assert.deepEqual(p.hospedes.map((h) => [h.nome, h.cpf, h.responsavel, h.whatsapp, h.email, h.aceita_ofertas]), [
      ['Maria de Teste', CPF_A, true, '61999990000', 'maria@exemplo.invalid', true],
      ['João de Teste', CPF_B, false, null, null, false],
    ]);
    assert.ok(p.hospedes.every((h) => h.consentimento_em === ANTES.toISOString()));
    semSegredos(linhas);
  });

  test('502 quando o banco falha, sem vazar a chave nem o texto do banco', async () => {
    const respostas = [() => json({ code: '23505', message: `duplicate key cpf ${CPF_A}` }, 409)];
    const { handler, linhas } = montar(criarPreCheckin, { respostas });
    const r = await pedir(handler, '/api/pre-checkin', ENVIO);
    assert.deepEqual(r, { status: 502, corpo: { success: false, error: 'falha_no_cadastro' } });
    assert.match(linhas.join('\n'), /HTTP 409 \(23505\)/);
    semSegredos(linhas);
  });

  test('502 em erro de rede', async () => {
    const { handler, linhas } = montar(criarPreCheckin, { respostas: [] });
    const r = await pedir(handler, '/api/pre-checkin', ENVIO);
    assert.equal(r.status, 502);
    semSegredos(linhas);
  });
});

describe('cadastros (anfitrião)', () => {
  const SENHA = ENV.GATE_ADMIN_SECRET;

  test('rota', () => assert.equal(configCadastros.path, '/api/cadastros'));

  test('senha errada ou ausente nunca chega ao banco', async () => {
    for (const [corpo, status, erro] of [
      [{ acao: 'listar' }, 400, 'pedido_malformado'],
      [{ senha: 'senha-errada-de-teste-000', acao: 'listar' }, 401, 'senha_invalida'],
    ]) {
      const { handler, chamadas, linhas } = montar(criarCadastros);
      const r = await pedir(handler, '/api/cadastros', corpo);
      assert.deepEqual([r.status, r.corpo.error, chamadas.length], [status, erro, 0]);
      assert.ok(!linhas.join('\n').includes('senha-errada-de-teste-000'));
    }
  });

  test('500 se a senha configurada for curta', async () => {
    const { handler } = montar(criarCadastros, { env: { ...ENV, GATE_ADMIN_SECRET: 'curta' } });
    const r = await pedir(handler, '/api/cadastros', { senha: 'curta', acao: 'listar' });
    assert.deepEqual([r.status, r.corpo.error], [500, 'configuracao_ausente']);
  });

  test('ação inválida, id inválido e Supabase ausente', async () => {
    const casos = [
      [ENV, { senha: SENHA, acao: 'exportar' }, 400, 'acao_invalida'],
      [ENV, { senha: SENHA, acao: 'apagar', reservaId: "1-2' or 1=1" }, 400, 'pedido_malformado'],
      [{ ...ENV, SUPABASE_URL: 'http://sem-https.invalid' }, { senha: SENHA, acao: 'listar' }, 503, 'cadastro_indisponivel'],
    ];
    for (const [env, corpo, status, erro] of casos) {
      const { handler, chamadas } = montar(criarCadastros, { env });
      const r = await pedir(handler, '/api/cadastros', corpo);
      assert.deepEqual([r.status, r.corpo.error, chamadas.length], [status, erro, 0]);
    }
  });

  test('"listar" devolve as pessoas em ordem, só de 2 dias atrás em diante', async () => {
    const linha = {
      id: ID,
      entrada: '2026-12-17T17:00:00+00:00',
      saida: '2026-12-21T14:00:00+00:00',
      chegada: '15:30',
      placa: 'ABC1D23',
      ocasiao: '',
      enviado_em: '2026-12-01T12:00:00+00:00',
      hospedes: [
        { nome: 'João de Teste', cpf: CPF_B, responsavel: false, ordem: 2, whatsapp: null, email: null, aceita_ofertas: false },
        { nome: 'Maria de Teste', cpf: CPF_A, responsavel: true, ordem: 1, whatsapp: '61999990000', email: 'maria@exemplo.invalid', aceita_ofertas: true },
      ],
    };
    const aparelho = {
      id: '0b8f6c1e-2a4d-4c59-9d2e-7a1b3c4d5e6f',
      reserva_id: ID,
      rotulo: 'Maria de Teste',
      cpf: CPF_A,
      criado_em: '2026-12-02T12:00:00+00:00',
      ultimo_uso: null,
    };
    const { handler, chamadas, linhas } = montar(criarCadastros, {
      respostas: [() => json([linha, { id: 'lixo' }]), () => json([aparelho, { id: 'lixo' }])],
    });
    const r = await pedir(handler, '/api/cadastros', { senha: SENHA, acao: 'listar' });
    assert.equal(r.status, 200);
    // Aparelhos: sem CPF e sem a chave; só o que o anfitrião precisa ver.
    assert.deepEqual(r.corpo.aparelhos, [
      {
        id: aparelho.id,
        reservaId: ID,
        nome: 'Maria de Teste',
        tipo: 'hospede',
        ativadoEm: '2026-12-02T12:00:00.000Z',
        ultimoUso: null,
      },
    ]);
    assert.equal(new URL(chamadas[1].url).pathname, '/rest/v1/passkeys');
    assert.equal(r.corpo.reservas.length, 1);
    const [reserva] = r.corpo.reservas;
    assert.deepEqual([reserva.reservaId, reserva.entrada, reserva.chegada], [ID, ENTRADA.toISOString(), '15:30']);
    assert.deepEqual(reserva.pessoas, [
      { nome: 'Maria de Teste', cpf: CPF_A, responsavel: true, whatsapp: '61999990000', email: 'maria@exemplo.invalid', aceitaOfertas: true },
      { nome: 'João de Teste', cpf: CPF_B, responsavel: false, whatsapp: '', email: '', aceitaOfertas: false },
    ]);
    const desde = new Date(ANTES.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString();
    assert.equal(new URL(chamadas[0].url).searchParams.get('saida'), `gte.${desde}`);
    semSegredos(linhas);
  });

  test('"apagar" manda DELETE só da reserva pedida, e dos celulares ativados com CPF', async () => {
    const vazio = () => new Response(null, { status: 204 });
    const { handler, chamadas } = montar(criarCadastros, { respostas: [vazio, vazio] });
    const r = await pedir(handler, '/api/cadastros', { senha: SENHA, acao: 'apagar', reservaId: ID });
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.deepEqual(chamadas.map((c) => c.init.method), ['DELETE', 'DELETE']);
    const aparelhos = new URL(chamadas[0].url);
    assert.equal(aparelhos.pathname, '/rest/v1/passkeys');
    assert.equal(aparelhos.searchParams.get('reserva_id'), `eq.${ID}`);
    assert.equal(aparelhos.searchParams.get('cpf'), 'not.is.null');
    assert.equal(new URL(chamadas[1].url).search, `?id=eq.${ID}`);
  });

  test('"remover-aparelho" apaga só o aparelho pedido', async () => {
    const aparelhoId = '0b8f6c1e-2a4d-4c59-9d2e-7a1b3c4d5e6f';
    const { handler, chamadas } = montar(criarCadastros, { respostas: [() => new Response(null, { status: 204 })] });
    const r = await pedir(handler, '/api/cadastros', { senha: SENHA, acao: 'remover-aparelho', aparelhoId });
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.equal(chamadas[0].init.method, 'DELETE');
    assert.equal(new URL(chamadas[0].url).pathname, '/rest/v1/passkeys');
    assert.equal(new URL(chamadas[0].url).search, `?id=eq.${aparelhoId}`);
  });

  test('"remover-aparelho" e "link-ativacao" recusam pedido malformado sem tocar no banco', async () => {
    const ruins = [
      { acao: 'remover-aparelho' },
      { acao: 'remover-aparelho', aparelhoId: "x' or 1=1" },
      { acao: 'link-ativacao', reservaId: ID },
      { acao: 'link-ativacao', reservaId: ID, nome: ' ' },
      { acao: 'link-ativacao', reservaId: 'lixo', nome: 'Tia Ana' },
    ];
    for (const corpo of ruins) {
      const { handler, chamadas } = montar(criarCadastros);
      const r = await pedir(handler, '/api/cadastros', { senha: SENHA, ...corpo });
      assert.deepEqual([r.status, r.corpo.error, chamadas.length], [400, 'pedido_malformado', 0]);
    }
  });

  test('"link-ativacao" devolve um código que vale para aquela reserva, sem usar o banco', async () => {
    const { handler, chamadas, linhas } = montar(criarCadastros);
    const r = await pedir(handler, '/api/cadastros', { senha: SENHA, acao: 'link-ativacao', reservaId: ID, nome: '  Tia   Ana ' });
    assert.equal(r.status, 200);
    assert.equal(chamadas.length, 0);
    const lida = lerAtivacao(r.corpo.ativacao, { reservaId: ID, agora: ANTES, segredo: ENV.GATE_LINK_SECRET });
    assert.equal(lida.rotulo, 'Tia Ana');
    assert.equal(lerAtivacao(r.corpo.ativacao, { reservaId: '1-2', agora: ANTES, segredo: ENV.GATE_LINK_SECRET }), null);
    semSegredos(linhas);
  });

  test('502 quando o banco falha', async () => {
    const { handler, linhas } = montar(criarCadastros, { respostas: [() => json({ message: 'x' }, 500)] });
    const r = await pedir(handler, '/api/cadastros', { senha: SENHA, acao: 'listar' });
    assert.deepEqual([r.status, r.corpo.error], [502, 'falha_no_cadastro']);
    semSegredos(linhas);
  });
});

describe('cliente do Supabase', () => {
  test('problemaDoSupabase nunca devolve os valores', () => {
    assert.equal(problemaDoSupabase(ENV), null);
    assert.equal(problemaDoSupabase({ ...ENV, SUPABASE_URL: '' }), 'SUPABASE_URL ausente');
    assert.equal(problemaDoSupabase({ ...ENV, SUPABASE_URL: 'nada' }), 'SUPABASE_URL não é uma URL');
  });

  test('sem endereço ou chave, lança erro de configuração', () => {
    assert.throws(() => criarClienteSupabase({ url: '', chave: 'x' }), SupabaseErro);
  });

  test('id fora do formato é recusado antes de qualquer rede', async () => {
    let chamou = false;
    const banco = criarClienteSupabase({
      url: ENV.SUPABASE_URL,
      chave: ENV.SUPABASE_SERVICE_ROLE_KEY,
      fetch: async () => {
        chamou = true;
        return json([]);
      },
    });
    await assert.rejects(banco.apagar('1-2&id=neq.0'), (e) => e instanceof SupabaseErro && e.tipo === 'pedido');
    await assert.rejects(banco.buscarNomes('*'), SupabaseErro);
    assert.equal(chamou, false);
  });

  test('erro de rede vira SupabaseErro sem a mensagem original', async () => {
    const banco = criarClienteSupabase({
      url: ENV.SUPABASE_URL,
      chave: ENV.SUPABASE_SERVICE_ROLE_KEY,
      fetch: async () => {
        throw new TypeError(`falhou ${ENV.SUPABASE_SERVICE_ROLE_KEY}`);
      },
    });
    await assert.rejects(banco.buscarNomes(ID), (e) => e.tipo === 'rede' && !e.message.includes('chave'));
  });
});
