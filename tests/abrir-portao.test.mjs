import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import handlerPadrao, {
  criarHandler,
  TAMANHO_MAXIMO_CORPO,
  MARGEM_ANTES_MS,
  MARGEM_DEPOIS_MS,
  config,
} from '../netlify/functions/abrir-portao.mjs';

const HORA = 60 * 60 * 1000;
import { criarToken } from '../netlify/functions/lib/token.mjs';
import { criarDesafio, VALIDADE_DESAFIO_MS } from '../netlify/functions/lib/webauthn.mjs';
import { criarAutenticador } from './apoio/autenticador.mjs';

// Valores obviamente falsos.
const ENV = Object.freeze({
  TUYA_ACCESS_ID: 'id-de-teste',
  TUYA_ACCESS_SECRET: 'segredo-tuya-de-teste',
  TUYA_DEVICE_ID: 'aparelho-de-teste',
  GATE_LINK_SECRET: 'segredo-de-teste',
  // Ponto inventado no meio do Atlântico: não é a casa.
  CASA_LAT: '0.000000',
  CASA_LNG: '-25.000000',
});
/** A uns 20 m da casa de teste, com GPS bom. */
const PERTO = Object.freeze({ lat: 0.00018, lng: -25, precisao: 12 });
const ENTRADA = new Date('2026-12-17T17:00:00Z');
const SAIDA = new Date('2026-12-21T14:00:00Z');
const AGORA = new Date('2026-12-18T12:34:56Z');
const TOKEN_VALIDO = criarToken({ entrada: ENTRADA, saida: SAIDA }, ENV.GATE_LINK_SECRET);
const URL = 'https://cantinho-da-de.netlify.app/api/abrir-portao';
const RESERVA = `${ENTRADA.getTime() / 1000}-${SAIDA.getTime() / 1000}`;

// O banco da biometria é simulado à parte: `chamadas` continua contando só a Tuya.
const BANCO = 'https://banco-de-teste.supabase.co';
const ENV_COMPLETO = Object.freeze({
  ...ENV,
  SUPABASE_URL: BANCO,
  SUPABASE_SERVICE_ROLE_KEY: 'chave-de-servico-de-teste',
});
const CELULAR = criarAutenticador({ origem: 'https://cantinho-da-de.netlify.app' });

/** Corpo completo: token + desafio + assinatura do celular ativado. */
function corpoCompleto(agora = AGORA, { celular = CELULAR, mudar, local = PERTO } = {}) {
  const desafio = criarDesafio({ reservaId: RESERVA, agora, segredo: ENV.GATE_LINK_SECRET });
  return { token: TOKEN_VALIDO, desafio, passkey: celular.assinar(desafio, mudar), ...(local ? { local } : {}) };
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

function montar({ env = ENV_COMPLETO, respostas, agora = AGORA, banco = 'ok', ajustes = [] } = {}) {
  const chamadas = [];
  const chamadasAoBanco = [];
  const responderBanco = (url, init) => {
    chamadasAoBanco.push({ url, metodo: init.method });
    if (banco === 'fora') throw new TypeError('fetch failed');
    if (new globalThis.URL(url).pathname.endsWith('/ajustes_reserva')) return json(ajustes);
    if (init.method === 'PATCH') {
      return banco === 'uso-falha' ? new Response('{}', { status: 500 }) : new Response(null, { status: 204 });
    }
    const pedida = new globalThis.URL(url).searchParams.get('credencial_id');
    const mesmaReserva = new globalThis.URL(url).searchParams.get('reserva_id') === `eq.${RESERVA}`;
    const linhas =
      banco !== 'vazio' && mesmaReserva && pedida === `eq.${CELULAR.id}`
        ? [{ chave_publica: CELULAR.chavePublica, algoritmo: -7, rotulo: 'Maria de Teste' }]
        : [];
    return json(linhas);
  };
  const fila = [
    ...(respostas ?? [
      () => json({ success: true, result: { access_token: 'token-de-teste', expire_time: 7200 } }),
      () => json({ success: true, result: true }),
      () => json({ success: true, result: true }),
    ]),
  ];
  const fetch = async (url, init) => {
    if (String(url).startsWith(BANCO)) return responderBanco(String(url), init);
    chamadas.push({ url: String(url), init });
    const r = fila.shift();
    if (!r) throw new Error('rede inesperada');
    return r();
  };
  const logs = { info: [], error: [], warn: [] };
  const log = {
    info: (...a) => logs.info.push(a.join(' ')),
    error: (...a) => logs.error.push(a.join(' ')),
    warn: (...a) => logs.warn.push(a.join(' ')),
  };
  const esperas = [];
  const esperar = async (ms) => {
    esperas.push(ms);
  };
  const handler = criarHandler({ env, fetch, agora: () => agora, log, esperar });
  return { handler, chamadas, chamadasAoBanco, logs, esperas };
}

const post = (corpo, headers = { 'content-type': 'application/json' }) =>
  new Request(URL, {
    method: 'POST',
    headers,
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  });

async function ler(resp) {
  assert.match(resp.headers.get('content-type') ?? '', /application\/json/);
  return { status: resp.status, corpo: await resp.json() };
}

describe('abrir-portao', () => {
  test('exporta um handler padrão (formato Netlify Functions v2)', () => {
    assert.equal(typeof handlerPadrao, 'function');
  });

  test('sucesso: 200, chama a Tuya duas vezes e registra a abertura', async () => {
    const { handler, chamadas, logs } = montar();
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.equal(chamadas.length, 3);
    assert.match(chamadas[1].url, /\/v1\.0\/iot-03\/devices\/aparelho-de-teste\/commands$/);

    assert.equal(logs.info.length, 1);
    const linha = logs.info[0];
    // Horários em Brasília: abertura 09:34:56, entrada 14:00, saída 11:00.
    assert.match(linha, /2026-12-18 09:34:56/);
    assert.match(linha, /2026-12-17 14:00/);
    assert.match(linha, /2026-12-21 11:00/);
    for (const proibido of [TOKEN_VALIDO, ...Object.values(ENV)]) {
      assert.ok(!linha.includes(proibido), `log contém dado sensível: ${proibido}`);
    }
  });

  for (const metodo of ['GET', 'PUT', 'DELETE', 'PATCH']) {
    test(`405 para ${metodo}`, async () => {
      const { handler, chamadas } = montar();
      const resp = await handler(new Request(URL, { method: metodo }));
      assert.equal(resp.headers.get('allow'), 'POST');
      assert.deepEqual(await ler(resp), {
        status: 405,
        corpo: { success: false, error: 'metodo_nao_permitido' },
      });
      assert.equal(chamadas.length, 0);
    });
  }

  for (const nome of Object.keys(ENV)) {
    test(`500 configuracao_ausente sem ${nome}`, async () => {
      const env = { ...ENV, [nome]: '' };
      const { handler, chamadas, logs } = montar({ env });
      const r = await ler(await handler(post(corpoCompleto())));
      assert.deepEqual(r, { status: 500, corpo: { success: false, error: 'configuracao_ausente' } });
      assert.equal(chamadas.length, 0);
      // O log diz qual nome falta, nunca valores.
      assert.ok(logs.error.some((l) => l.includes(nome)));
    });
  }

  const corposRuins = {
    'JSON inválido': '{token:',
    'corpo vazio': '',
    'JSON não é objeto': '"abc"',
    'array': '[]',
    'sem token': '{}',
    'token não é string': '{"token": 123}',
    'token malformado': '{"token": "sem-ponto"}',
    'corpo grande demais': JSON.stringify({ token: 'a'.repeat(5000) }),
  };
  for (const [nome, corpo] of Object.entries(corposRuins)) {
    test(`400 token_malformado: ${nome}`, async () => {
      const { handler, chamadas } = montar();
      const r = await ler(await handler(post(corpo)));
      assert.deepEqual(r, { status: 400, corpo: { success: false, error: 'token_malformado' } });
      assert.equal(chamadas.length, 0, 'não pode chamar a Tuya');
    });
  }

  test('limite do corpo é pequeno e explícito', () => {
    assert.ok(TAMANHO_MAXIMO_CORPO > 0 && TAMANHO_MAXIMO_CORPO <= 4096);
  });

  test('400 quando content-length declarado passa do limite (sem ler o corpo)', async () => {
    const { handler, chamadas } = montar();
    const req = post(
      corpoCompleto(),
      { 'content-type': 'application/json', 'content-length': String(TAMANHO_MAXIMO_CORPO + 1) },
    );
    const r = await ler(await handler(req));
    assert.equal(r.status, 400);
    assert.equal(chamadas.length, 0);
  });

  test('401 token_invalido quando a assinatura não confere, sem chamar a Tuya', async () => {
    const { handler, chamadas } = montar();
    const alheio = criarToken({ entrada: ENTRADA, saida: SAIDA }, 'outro-segredo');
    const r = await ler(await handler(post({ token: alheio })));
    assert.deepEqual(r, { status: 401, corpo: { success: false, error: 'token_invalido' } });
    assert.equal(chamadas.length, 0);
  });

  test('sem margem: vale só do check-in ao check-out', () => {
    assert.equal(MARGEM_ANTES_MS, 0);
    assert.equal(MARGEM_DEPOIS_MS, 0);
  });

  test('no horário exato do check-in: 200, e o log mostra o período real da reserva', async () => {
    const { handler, chamadas, logs } = montar({ agora: new Date(ENTRADA.getTime()) });
    const r = await ler(await handler(post(corpoCompleto(ENTRADA))));
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.equal(chamadas.length, 3);
    assert.match(logs.info[0], /reserva de 2026-12-17 14:00:00 a 2026-12-21 11:00:00/);
  });

  test('no horário exato do check-out: 200', async () => {
    const { handler } = montar({ agora: new Date(SAIDA.getTime()) });
    const r = await ler(await handler(post(corpoCompleto(SAIDA))));
    assert.equal(r.status, 200);
  });

  test('1 minuto antes do check-in: 403 fora_do_periodo, sem chamar a Tuya', async () => {
    const { handler, chamadas } = montar({ agora: new Date(ENTRADA.getTime() - 60_000) });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 403, corpo: { success: false, error: 'fora_do_periodo' } });
    assert.equal(chamadas.length, 0);
  });

  test('3 h antes do check-in: 403 fora_do_periodo, sem chamar a Tuya', async () => {
    const { handler, chamadas } = montar({ agora: new Date(ENTRADA.getTime() - 3 * HORA) });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 403, corpo: { success: false, error: 'fora_do_periodo' } });
    assert.equal(chamadas.length, 0);
  });

  test('1 minuto depois do check-out: 403 fora_do_periodo, sem chamar a Tuya', async () => {
    const { handler, chamadas } = montar({ agora: new Date(SAIDA.getTime() + 60_000) });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 403, corpo: { success: false, error: 'fora_do_periodo' } });
    assert.equal(chamadas.length, 0);
  });

  test('502 falha_no_portao quando a Tuya responde erro, sem vazar detalhes', async () => {
    const { handler, logs } = montar({
      respostas: [() => json({ success: false, code: 1004, msg: 'sign invalid' })],
    });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 502, corpo: { success: false, error: 'falha_no_portao' } });
    assert.equal(logs.info.length, 0, 'não registra abertura em caso de falha');
    const tudo = logs.error.join('\n');
    assert.match(tudo, /1004/);
    for (const proibido of [TOKEN_VALIDO, ENV.TUYA_ACCESS_SECRET, ENV.GATE_LINK_SECRET]) {
      assert.ok(!tudo.includes(proibido));
    }
  });

  test('502 falha_no_portao em erro de rede', async () => {
    const { handler } = montar({
      respostas: [
        () => {
          throw new TypeError('fetch failed');
        },
      ],
    });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 502, corpo: { success: false, error: 'falha_no_portao' } });
  });

  test('502 falha_no_portao quando a Tuya devolve algo que não é JSON', async () => {
    const { handler } = montar({ respostas: [() => new Response('<html>')] });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.equal(r.status, 502);
  });

  test('config exportada: rota /api/abrir-portao e 5 chamadas por minuto por IP', () => {
    assert.deepEqual(config, {
      path: '/api/abrir-portao',
      rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
    });
    assert.equal(config.rateLimit.action, undefined, 'sem action: bloqueio padrão com 429');
  });

  test('sucesso espera 1 s entre o true e o false', async () => {
    const { handler, esperas, chamadas } = montar();
    await handler(post(corpoCompleto()));
    assert.deepEqual(esperas, [1000]);
    assert.match(chamadas[2].init.body, /"value":false/);
  });

  test('true falha: 502, sem false e sem espera', async () => {
    const { handler, chamadas, esperas } = montar({
      respostas: [
        () => json({ success: true, result: { access_token: 'token-de-teste' } }),
        () => json({ success: false, code: 2001, msg: 'device is offline' }),
      ],
    });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 502, corpo: { success: false, error: 'falha_no_portao' } });
    assert.equal(chamadas.length, 2);
    assert.deepEqual(esperas, []);
  });

  test('false falha uma vez: tenta de novo, 200, sem erro no log', async () => {
    const { handler, chamadas, logs } = montar({
      respostas: [
        () => json({ success: true, result: { access_token: 'token-de-teste' } }),
        () => json({ success: true, result: true }),
        () => {
          throw new TypeError('fetch failed');
        },
        () => json({ success: true, result: true }),
      ],
    });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.equal(chamadas.length, 4);
    assert.equal(logs.error.length, 0);
    assert.equal(logs.info.length, 1);
  });

  test('false falha duas vezes: 200 (o portão abriu) e console.error claro, sem segredo', async () => {
    const { handler, chamadas, logs } = montar({
      respostas: [
        () => json({ success: true, result: { access_token: 'token-de-teste' } }),
        () => json({ success: true, result: true }),
        () => json({ success: false, code: 1010, msg: 'token is expired' }),
        () => {
          throw new Error(`caiu ${ENV.TUYA_ACCESS_SECRET}`);
        },
      ],
    });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.equal(chamadas.length, 4);
    assert.equal(logs.info.length, 1, 'uma linha só por abertura');
    assert.equal(logs.error.length, 1);
    assert.match(logs.error[0], /desligamento de segurança falhou/i);
    assert.match(logs.error[0], /2 tentativas/);
    const tudo = [...logs.info, ...logs.error].join('\n');
    for (const proibido of [TOKEN_VALIDO, 'token-de-teste', ...Object.values(ENV)]) {
      assert.ok(!tudo.includes(proibido), `log contém: ${proibido}`);
    }
  });

  // ── Face ID: o link sozinho não abre ──

  const semTuya = async (opcoes, corpo, esperado) => {
    const { handler, chamadas, logs } = montar(opcoes);
    const r = await ler(await handler(post(corpo)));
    assert.deepEqual(r, { status: esperado[0], corpo: { success: false, error: esperado[1] } });
    assert.equal(chamadas.length, 0, 'não pode chamar a Tuya');
    assert.equal(logs.info.length, 0, 'não registra abertura');
    return logs;
  };

  test('só o token, sem biometria: 401 biometria_necessaria', async () => {
    await semTuya({}, { token: TOKEN_VALIDO }, [401, 'biometria_necessaria']);
    await semTuya({}, { token: TOKEN_VALIDO, passkey: 'sim' }, [401, 'biometria_necessaria']);
    await semTuya({}, { token: TOKEN_VALIDO, passkey: {} }, [401, 'biometria_necessaria']);
  });

  test('desafio ausente, vencido ou de outra reserva: 401 desafio_invalido', async () => {
    const completo = corpoCompleto();
    await semTuya({}, { ...completo, desafio: undefined }, [401, 'desafio_invalido']);
    const vencido = new Date(AGORA.getTime() + VALIDADE_DESAFIO_MS + 1000);
    await semTuya({ agora: vencido }, completo, [401, 'desafio_invalido']);
    const alheio = criarDesafio({ reservaId: '1-2', agora: AGORA, segredo: ENV.GATE_LINK_SECRET });
    await semTuya({}, { ...completo, desafio: alheio }, [401, 'desafio_invalido']);
  });

  test('celular que não foi ativado nesta reserva: 401 celular_nao_ativado', async () => {
    const intruso = criarAutenticador({ origem: 'https://cantinho-da-de.netlify.app' });
    await semTuya({}, corpoCompleto(AGORA, { celular: intruso }), [401, 'celular_nao_ativado']);
    await semTuya({ banco: 'vazio' }, corpoCompleto(), [401, 'celular_nao_ativado']);
  });

  test('assinatura de outro aparelho usando o id do ativado: 401 biometria_invalida', async () => {
    const intruso = criarAutenticador({ origem: 'https://cantinho-da-de.netlify.app' });
    const corpo = corpoCompleto(AGORA, { celular: intruso });
    const logs = await semTuya({}, { ...corpo, passkey: { ...corpo.passkey, id: CELULAR.id } }, [401, 'biometria_invalida']);
    assert.match(logs.warn.join('\n'), /assinatura/);
  });

  test('sem biometria conferida (só toque) ou feita em outro site: 401 biometria_invalida', async () => {
    await semTuya({}, corpoCompleto(AGORA, { mudar: { autenticador: { bits: 0x01 } } }), [401, 'biometria_invalida']);
    await semTuya({}, corpoCompleto(AGORA, { mudar: { cliente: { origin: 'https://falso.example' } } }), [401, 'biometria_invalida']);
  });

  test('sem banco configurado o portão não abre pelo link: 503 biometria_indisponivel', async () => {
    const logs = await semTuya({ env: ENV }, corpoCompleto(), [503, 'biometria_indisponivel']);
    assert.ok(logs.error.some((l) => l.includes('SUPABASE_URL')));
  });

  test('banco fora do ar: 502 falha_na_biometria, sem abrir', async () => {
    await semTuya({ banco: 'fora' }, corpoCompleto(), [502, 'falha_na_biometria']);
  });

  test('sucesso consulta a credencial desta reserva e anota o uso', async () => {
    const { handler, chamadasAoBanco } = montar();
    await handler(post(corpoCompleto()));
    assert.deepEqual(chamadasAoBanco.map((c) => c.metodo), ['GET', 'GET', 'PATCH']);
    assert.ok(chamadasAoBanco[0].url.includes(`ajustes_reserva?`));
    assert.ok(chamadasAoBanco[0].url.includes(`reserva_id=eq.${RESERVA}`));
    assert.ok(chamadasAoBanco[1].url.includes(`reserva_id=eq.${RESERVA}`));
  });

  test('falha ao anotar o uso não impede a abertura', async () => {
    const { handler, chamadas } = montar({ banco: 'uso-falha' });
    const r = await ler(await handler(post(corpoCompleto())));
    assert.equal(r.status, 200);
    assert.equal(chamadas.length, 3);
  });

  test('resposta não é guardada em cache', async () => {
    const { handler } = montar();
    const resp = await handler(post(corpoCompleto()));
    assert.match(resp.headers.get('cache-control') ?? '', /no-store/);
  });
});

describe('abrir-portao: só abre perto da casa', () => {
  // 0,001° de latitude são cerca de 111 m.
  const A_90_M = { lat: 0.00081, lng: -25, precisao: 10 };
  const A_120_M = { lat: 0.00108, lng: -25, precisao: 10 };

  test('dentro do raio abre e o log traz só a distância arredondada', async () => {
    const { handler, chamadas, logs } = montar();
    const r = await ler(await handler(post(corpoCompleto(AGORA, { local: A_90_M }))));
    assert.deepEqual(r, { status: 200, corpo: { success: true } });
    assert.equal(chamadas.length, 3);
    assert.match(logs.info[0], /dentro do raio, a cerca de 90 m/);
    const tudo = JSON.stringify(logs);
    assert.ok(!tudo.includes('0.00081') && !tudo.includes('-25'), 'a coordenada do hóspede não vai para o log');
  });

  test('fora do raio: 403 longe_do_portao, sem chamar a Tuya', async () => {
    const { handler, chamadas, logs } = montar();
    const r = await ler(await handler(post(corpoCompleto(AGORA, { local: A_120_M }))));
    assert.deepEqual(r, { status: 403, corpo: { success: false, error: 'longe_do_portao' } });
    assert.equal(chamadas.length, 0);
    assert.ok(logs.warn.some((l) => /longe_do_portao, a cerca de 120 m/.test(l)));
    assert.equal(logs.info.length, 0);
  });

  test('GPS impreciso: 403 localizacao_imprecisa, mesmo com o ponto em cima da casa', async () => {
    const { handler, chamadas } = montar();
    const local = { lat: 0, lng: -25, precisao: 101 };
    const r = await ler(await handler(post(corpoCompleto(AGORA, { local }))));
    assert.deepEqual(r, { status: 403, corpo: { success: false, error: 'localizacao_imprecisa' } });
    assert.equal(chamadas.length, 0);
  });

  test('sem posição ou com posição malformada: 400 localizacao_necessaria, sem Tuya', async () => {
    const ruins = [
      null,
      'perto',
      [0, -25, 10],
      {},
      { lat: 0, lng: -25 },
      { lat: '0', lng: -25, precisao: 10 },
      { lat: 91, lng: -25, precisao: 10 },
      { lat: 0, lng: -181, precisao: 10 },
      { lat: 0, lng: -25, precisao: -1 },
      { lat: Number.NaN, lng: -25, precisao: 10 },
    ];
    for (const local of ruins) {
      const { handler, chamadas } = montar();
      const corpo = { ...corpoCompleto(AGORA, { local: null }), ...(local === null ? {} : { local }) };
      const r = await ler(await handler(post(corpo)));
      assert.deepEqual([r.status, r.corpo.error, chamadas.length], [400, 'localizacao_necessaria', 0], JSON.stringify(local));
    }
  });

  test('a posição só é olhada depois da biometria', async () => {
    const { handler } = montar();
    const corpo = { token: TOKEN_VALIDO, local: A_120_M };
    const r = await ler(await handler(post(corpo)));
    assert.equal(r.corpo.error, 'biometria_necessaria');
  });

  test('coordenada da casa inválida no env: 500 e nada abre', async () => {
    for (const troca of [{ CASA_LAT: 'abc' }, { CASA_LAT: '95' }, { CASA_LNG: '1e2' }, { CASA_RAIO_M: '5' }, { CASA_RAIO_M: 'x' }]) {
      const { handler, chamadas, logs } = montar({ env: { ...ENV_COMPLETO, ...troca } });
      const r = await ler(await handler(post(corpoCompleto())));
      assert.deepEqual([r.status, r.corpo.error, chamadas.length], [500, 'configuracao_ausente', 0]);
      assert.ok(logs.error.some((l) => l.includes('CASA_LAT')));
    }
  });

  test('CASA_RAIO_M muda o raio', async () => {
    const { handler } = montar({ env: { ...ENV_COMPLETO, CASA_RAIO_M: '150' } });
    const r = await ler(await handler(post(corpoCompleto(AGORA, { local: A_120_M }))));
    assert.equal(r.status, 200);
  });
});
