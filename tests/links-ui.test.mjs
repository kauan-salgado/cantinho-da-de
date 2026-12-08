import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buscarLinks, formatarPeriodo, mensagemDeErro } from '../links.js';

test('página privada usa POST e não persiste nem injeta dados HTML', () => {
  const html = readFileSync(new URL('../links.html', import.meta.url), 'utf8');
  const modulo = readFileSync(new URL('../links.js', import.meta.url), 'utf8');
  assert.match(html, /<meta name="robots" content="noindex, nofollow"\s*\/>/);
  assert.match(html, /<form[^>]*method="post"/);
  assert.match(html, /type="password"[\s\S]*autocomplete="current-password"[\s\S]*required/);
  assert.doesNotMatch(modulo, /localStorage|sessionStorage|document\.cookie|innerHTML/);
  assert.match(modulo, /navigator\.clipboard\.writeText/);
});

test('buscarLinks envia POST JSON e devolve as reservas', async () => {
  let requisicao;
  const reservas = [
    { entrada: '2026-11-20', saida: '2026-11-22', tipo: 'reserva', link: 'https://exemplo.invalid/#portao=a.b' },
    { entrada: '2026-11-13', saida: '2026-11-15', tipo: 'bloqueio', link: 'https://exemplo.invalid/#portao=c.d' },
  ];
  const reservasOrdenadas = [reservas[1], reservas[0]];
  const resultado = await buscarLinks('senha-falsa', async (...args) => {
    requisicao = args;
    return { status: 200, json: async () => ({ success: true, data: { reservas } }) };
  });
  assert.deepEqual(resultado, { ok: true, reservas: reservasOrdenadas });
  assert.equal(requisicao[0], '/api/links-do-portao');
  assert.equal(requisicao[1].method, 'POST');
  assert.equal(requisicao[1].headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(requisicao[1].body), { senha: 'senha-falsa' });
});

test('buscarLinks reconhece 429 antes de ler o corpo', async () => {
  let tentouLerJson = false;
  const resultado = await buscarLinks('senha-falsa', async () => ({
    status: 429,
    json: async () => { tentouLerJson = true; throw new SyntaxError('corpo vazio'); },
  }));
  assert.deepEqual(resultado, { ok: false, erro: 'muitas_tentativas' });
  assert.equal(tentouLerJson, false);
});

test('buscarLinks trata resposta que não é JSON', async () => {
  const resultado = await buscarLinks('senha-falsa', async () => ({
    status: 502,
    json: async () => { throw new SyntaxError('not JSON'); },
  }));
  assert.deepEqual(resultado, { ok: false, erro: 'resposta_invalida' });
});

test('buscarLinks trata erro de rede', async () => {
  const resultado = await buscarLinks('senha-falsa', async () => { throw new TypeError('offline'); });
  assert.deepEqual(resultado, { ok: false, erro: 'falha_na_rede' });
});

test('buscarLinks devolve código de erro do servidor', async () => {
  const resultado = await buscarLinks('senha-falsa', async () => ({
    status: 401,
    json: async () => ({ success: false, error: 'senha_invalida' }),
  }));
  assert.deepEqual(resultado, { ok: false, erro: 'senha_invalida' });
});

test('formatarPeriodo formata dia da semana e datas sem depender do fuso', () => {
  const modulo = pathToFileURL(new URL('../links.js', import.meta.url).pathname).href;
  const script = `import { formatarPeriodo } from ${JSON.stringify(modulo)}; process.stdout.write(formatarPeriodo('2026-11-20', '2026-11-22'));`;
  for (const TZ of ['Pacific/Honolulu', 'Pacific/Kiritimati', 'America/Sao_Paulo']) {
    const saida = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { PATH: process.env.PATH, TZ },
      encoding: 'utf8',
    });
    assert.equal(saida, 'sex, 20/11 → dom, 22/11');
  }
  assert.equal(formatarPeriodo('2026-11-20', '2026-11-22'), 'sex, 20/11 → dom, 22/11');
});

test('formatarPeriodo rejeita datas inválidas', () => {
  assert.throws(() => formatarPeriodo('2026-02-30', '2026-03-01'), RangeError);
  assert.throws(() => formatarPeriodo('20/11/2026', '2026-11-22'), RangeError);
});

for (const [codigo, mensagem] of [
  ['senha_invalida', 'Senha incorreta.'],
  ['muitas_tentativas', 'Muitas tentativas. Aguarde um minuto.'],
  ['falha_no_calendario', 'Não consegui ler o calendário do Airbnb agora.'],
  ['configuracao_ausente', 'A página ainda não foi configurada no Netlify.'],
  ['qualquer_outro', 'Não foi possível carregar os links.'],
]) {
  test(`mensagemDeErro traduz ${codigo}`, () => {
    assert.equal(mensagemDeErro(codigo), mensagem);
  });
}

// ── Ajuste por reserva ──
{
  const {
    valoresDaReserva, horaCurta, textoDosHorarios, montarAjuste, salvarAjuste, mensagemDeErroDoAjuste, buscarCadastros,
  } = await import('../links.js');
  const { test } = await import('node:test');
  const { default: assert } = await import('node:assert/strict');
  const responder = (corpo, status = 200) => async (url, init) => {
    responder.ultimo = JSON.parse(init.body);
    return new Response(JSON.stringify(corpo), { status });
  };

  test('ajuste: sem ajuste valem 14h, 11h e 6 pessoas; com ajuste, o que foi salvo', () => {
    assert.deepEqual(valoresDaReserva([], '1-2'), { checkin: '14:00', checkout: '11:00', limitePessoas: 6 });
    const ajustes = [{ reservaId: '1-2', checkin: '10:00', checkout: null, limitePessoas: 10 }];
    assert.deepEqual(valoresDaReserva(ajustes, '1-2'), { checkin: '10:00', checkout: '11:00', limitePessoas: 10 });
    assert.deepEqual(valoresDaReserva(ajustes, '3-4').checkin, '14:00');
  });

  test('ajuste: linha de horários mostra o limite só quando foge do padrão', () => {
    assert.equal(horaCurta('14:00'), '14h');
    assert.equal(horaCurta('09:30'), '9h30');
    assert.equal(horaCurta('lixo'), '');
    assert.equal(textoDosHorarios({ checkin: '14:00', checkout: '11:00', limitePessoas: 6 }), 'Check-in às 14h · Check-out às 11h');
    assert.equal(
      textoDosHorarios({ checkin: '10:00', checkout: '16:30', limitePessoas: 10 }),
      'Check-in às 10h · Check-out às 16h30 · até 10 pessoas',
    );
  });

  test('ajuste: o que está no padrão vai vazio no pedido', () => {
    assert.deepEqual(montarAjuste({ checkin: '14:00', checkout: '11:00', limitePessoas: '6' }), { checkin: '', checkout: '', limitePessoas: '' });
    assert.deepEqual(montarAjuste({ checkin: '10:00', checkout: '16:00', limitePessoas: '10' }), { checkin: '10:00', checkout: '16:00', limitePessoas: 10 });
    assert.equal(montarAjuste({ checkin: '14:00', checkout: '11:00', limitePessoas: '' }).limitePessoas, '');
  });

  test('ajuste: salvar envia a ação certa e devolve o ajuste; erro traz o campo', async () => {
    const ok = responder({ success: true, ajuste: { checkin: '10:00', checkout: null, limitePessoas: 10 } });
    const r = await salvarAjuste('senha-de-teste', '1-2', { checkin: '10:00', checkout: '11:00', limitePessoas: '10' }, ok);
    assert.deepEqual(r, { ok: true, ajuste: { reservaId: '1-2', checkin: '10:00', checkout: null, limitePessoas: 10 } });
    assert.deepEqual(responder.ultimo, {
      senha: 'senha-de-teste', acao: 'ajustar', reservaId: '1-2', checkin: '10:00', checkout: '', limitePessoas: 10,
    });
    const ruim = await salvarAjuste('s', '1-2', { checkin: '10:00', checkout: '11:00', limitePessoas: '99' },
      responder({ success: false, error: 'dados_invalidos', campo: 'limitePessoas' }, 422));
    assert.deepEqual([ruim.ok, ruim.erro, ruim.campo], [false, 'dados_invalidos', 'limitePessoas']);
    assert.match(mensagemDeErroDoAjuste(ruim.erro, ruim.campo), /1 a 30/);
    assert.match(mensagemDeErroDoAjuste('dados_invalidos', 'checkout'), /depois do check-in/);
    assert.match(mensagemDeErroDoAjuste('senha_invalida'), /Senha incorreta/);
  });

  test('ajuste: buscarCadastros devolve os ajustes e ignora linha malformada', async () => {
    const r = await buscarCadastros('s', responder({
      success: true, reservas: [], aparelhos: [],
      ajustes: [{ reservaId: '1-2', checkin: '10:00', checkout: '99:99', limitePessoas: 10 }, { checkin: '10:00' }],
    }));
    assert.deepEqual(r.ajustes, [{ reservaId: '1-2', checkin: '10:00', checkout: null, limitePessoas: 10 }]);
  });
}
