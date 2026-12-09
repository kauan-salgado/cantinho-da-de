import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { criarTrava, lerTokenDoHash, mensagemErroPortao, obterLocal, pedirAbertura, proximoEstado } from '../portao.js';

const estadoParado = { status: 'parado', trava: 0, erro: null };

test('botão travado continua focável com aria-disabled', () => {
  const modulo = readFileSync(new URL('../portao.js', import.meta.url), 'utf8');
  const estilos = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(modulo, /setAttribute\('aria-disabled', 'true'\)/);
  assert.doesNotMatch(modulo, /botao\.disabled\s*=/);
  assert.match(estilos, /\.portao-button\[aria-disabled="true"\]/);
  assert.match(estilos, /\.portao-button:not\(\[aria-disabled="true"\]\):hover/);
});

test('proximoEstado volta de sucesso a parado ao terminar a trava', () => {
  let estado = proximoEstado(estadoParado, { tipo: 'toque', agora: 1000 });
  estado = proximoEstado(estado, { tipo: 'resposta', ok: true });
  assert.equal(estado.status, 'acionado');
  assert.equal(proximoEstado(estado, { tipo: 'tempo', agora: 10_999 }).status, 'acionado');
  assert.deepEqual(proximoEstado(estado, { tipo: 'tempo', agora: 11_000 }), estadoParado);
});

test('mensagem de link fora do período usa a nova janela de validade', () => {
  assert.equal(
    mensagemErroPortao('fora_do_periodo'),
    'Este link só funciona durante a estadia, do horário do check-in até o horário do check-out.',
  );
});

test('textos de sucesso e botão descrevem o acionamento sem afirmar que o portão abriu', () => {
  const modulo = readFileSync(new URL('../portao.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<button[^>]*id="portao-abrir"[^>]*>Abrir \/ fechar portão<\/button>/);
  assert.match(modulo, /Abrir \/ fechar portão/);
  assert.match(modulo, /Acionando…/);
  assert.match(modulo, /Portão acionado · \$\{restante\} s/);
  assert.match(modulo, /Comando enviado ao portão\./);
  assert.match(modulo, /Pronto para acionar novamente\./);
  assert.doesNotMatch(modulo, /Portão aberto|Abrindo…/);
});

test('proximoEstado mantém o erro e o plano B após terminar a trava', () => {
  let estado = proximoEstado(estadoParado, { tipo: 'toque', agora: 1000 });
  estado = proximoEstado(estado, { tipo: 'resposta', ok: false, erro: 'falha_no_portao' });
  const depoisDaTrava = proximoEstado(estado, { tipo: 'tempo', agora: 11_000 });
  assert.equal(depoisDaTrava.status, 'erro');
  assert.equal(depoisDaTrava.erro, 'falha_no_portao');
  assert.equal(depoisDaTrava.trava, 0);
});

test('proximoEstado ignora segundo toque durante a trava', () => {
  const estado = proximoEstado(estadoParado, { tipo: 'toque', agora: 1000 });
  assert.deepEqual(proximoEstado(estado, { tipo: 'toque', agora: 2000 }), estado);
});

test('lerTokenDoHash aceita token portao em formato base64url.assinatura', () => {
  assert.equal(lerTokenDoHash('#portao=aaa.bbb'), 'aaa.bbb');
});

test('lerTokenDoHash devolve null sem token ou com outro parâmetro', () => {
  assert.equal(lerTokenDoHash(''), null);
  assert.equal(lerTokenDoHash('#outro=valor'), null);
});

test('lerTokenDoHash rejeita caracteres inválidos', () => {
  assert.equal(lerTokenDoHash('#portao=aaa/bbb.ccc'), null);
  assert.equal(lerTokenDoHash('#portao=aaa.bbb%3D'), null);
  assert.equal(lerTokenDoHash('#portao=aaa'), null);
});

test('criarTrava libera o primeiro toque e novamente após 10 segundos', () => {
  let tempo = 1000;
  const tocar = criarTrava(10_000, () => tempo);
  assert.equal(tocar(), true);
  assert.equal(tocar(), false);
  tempo = 10_999;
  assert.equal(tocar(), false);
  tempo = 11_000;
  assert.equal(tocar(), true);
});

test('pedirAbertura envia POST JSON e reconhece sucesso', async () => {
  let requisicao;
  const resultado = await pedirAbertura('aaa.bbb', async (...args) => {
    requisicao = args;
    return { json: async () => ({ success: true }) };
  });
  assert.deepEqual(resultado, { ok: true });
  assert.equal(requisicao[0], '/api/abrir-portao');
  assert.equal(requisicao[1].method, 'POST');
  assert.deepEqual(JSON.parse(requisicao[1].body), { token: 'aaa.bbb' });
});

test('pedirAbertura trata 429 sem tentar ler o corpo', async () => {
  let tentouLerJson = false;
  const resultado = await pedirAbertura('aaa.bbb', async () => ({
    status: 429,
    json: async () => {
      tentouLerJson = true;
      throw new SyntaxError('not JSON');
    },
  }));
  assert.deepEqual(resultado, { ok: false, erro: 'muitas_tentativas' });
  assert.equal(tentouLerJson, false);
});

for (const codigo of [
  'token_malformado', 'token_invalido', 'fora_do_periodo',
  'metodo_nao_permitido', 'configuracao_ausente', 'falha_no_portao',
]) {
  test(`pedirAbertura devolve erro ${codigo}`, async () => {
    const resultado = await pedirAbertura('aaa.bbb', async () => ({
      json: async () => ({ success: false, error: codigo }),
    }));
    assert.deepEqual(resultado, { ok: false, erro: codigo });
  });
}

test('pedirAbertura trata resposta que não é JSON', async () => {
  const resultado = await pedirAbertura('aaa.bbb', async () => ({
    json: async () => { throw new SyntaxError('invalid json'); },
  }));
  assert.deepEqual(resultado, { ok: false, erro: 'resposta_invalida' });
});

test('pedirAbertura trata erro de rede', async () => {
  const resultado = await pedirAbertura('aaa.bbb', async () => {
    throw new TypeError('network error');
  });
  assert.deepEqual(resultado, { ok: false, erro: 'falha_na_rede' });
});

const geoFalso = (resultado) => ({
  getCurrentPosition(sucesso, falha, opcoes) {
    geoFalso.opcoes = opcoes;
    if (resultado.coords) sucesso(resultado);
    else falha(resultado);
  },
});

test('obterLocal pede posição precisa e recente e devolve só lat, lng e precisão', async () => {
  const r = await obterLocal(geoFalso({ coords: { latitude: 0.5, longitude: -25.5, accuracy: 12, altitude: 3 } }));
  assert.deepEqual(r, { ok: true, local: { lat: 0.5, lng: -25.5, precisao: 12 } });
  assert.equal(geoFalso.opcoes.enableHighAccuracy, true);
  assert.ok(geoFalso.opcoes.timeout <= 10_000 && geoFalso.opcoes.maximumAge <= 10_000);
});

test('obterLocal traduz negada, imprecisa, indisponível e navegador sem suporte', async () => {
  assert.equal((await obterLocal(geoFalso({ code: 1 }))).erro, 'localizacao_negada');
  assert.equal((await obterLocal(geoFalso({ code: 2 }))).erro, 'localizacao_indisponivel');
  assert.equal((await obterLocal(geoFalso({ code: 3 }))).erro, 'localizacao_indisponivel');
  assert.equal((await obterLocal(geoFalso({ coords: { latitude: 0, longitude: 0, accuracy: 2500 } }))).erro, 'localizacao_imprecisa');
  assert.equal((await obterLocal(geoFalso({ coords: { latitude: 0, longitude: 0 } }))).erro, 'localizacao_indisponivel');
  assert.equal((await obterLocal(null)).erro, 'sem_localizacao');
});

test('cada falha de localização tem mensagem própria', () => {
  assert.match(mensagemErroPortao('localizacao_negada'), /iPhone.*Android/s);
  assert.match(mensagemErroPortao('localizacao_imprecisa'), /Localização Precisa/);
  assert.equal(mensagemErroPortao('longe_do_portao'), 'Aproxime-se do portão para abrir.');
  assert.match(mensagemErroPortao('localizacao_indisponivel'), /toque de novo/);
  assert.match(mensagemErroPortao('localizacao_necessaria'), /toque de novo/);
  assert.match(mensagemErroPortao('sem_localizacao'), /Safari/);
});

test('pedirAbertura manda a posição junto com a biometria', async () => {
  let corpo;
  await pedirAbertura('aaa.bbb', async (_url, init) => {
    corpo = JSON.parse(init.body);
    return new Response(JSON.stringify({ success: true }));
  }, { desafio: 'x.y', passkey: { id: 'abc' } }, { lat: 0.5, lng: -25.5, precisao: 12 });
  assert.deepEqual(corpo, { token: 'aaa.bbb', desafio: 'x.y', passkey: { id: 'abc' }, local: { lat: 0.5, lng: -25.5, precisao: 12 } });
});
