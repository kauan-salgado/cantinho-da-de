import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  VALIDADE_OPCOES_MS,
  assinarAbertura,
  ativarCelular,
  celularJaAtivado,
  identificarHospede,
  deBase64Url,
  lembrarAtivacao,
  lerAtivacaoDoHash,
  mensagemErroBiometria,
  montarCriacao,
  montarLeitura,
  opcoesVencidas,
  paraBase64Url,
  pedirOpcoes,
  suportaBiometria,
} from '../passkey.js';
import { mensagemErroPortao, pedirAbertura } from '../portao.js';
import {
  aparelhosDaReserva,
  buscarCadastros,
  detalhesDoAparelho,
  mensagemDeErroDoAparelho,
  pedirLinkDeAtivacao,
  removerAparelho,
} from '../links.js';
import { criarHandler as criarPasskey } from '../netlify/functions/passkey.mjs';
import { criarHandler as criarPortao } from '../netlify/functions/abrir-portao.mjs';
import { criarToken } from '../netlify/functions/lib/token.mjs';
import { reservaId } from '../netlify/functions/lib/cadastro.mjs';

const ler = (arquivo) => readFileSync(new URL(`../${arquivo}`, import.meta.url), 'utf8');
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

const OPCOES = Object.freeze({
  desafio: 'parte.assinatura',
  rpId: 'cantinho-da-de.netlify.app',
  rpNome: 'Cantinho da Dê',
  credenciais: ['AAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  cadastrados: 1,
  ativados: 0,
  convite: null,
  em: 1000,
});

describe('passkey.js: peças', () => {
  test('base64url vai e volta, sem +, / nem =', () => {
    const bytes = Uint8Array.from([251, 255, 254, 0, 1, 2, 3]);
    const texto = paraBase64Url(bytes);
    assert.match(texto, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(deBase64Url(texto), bytes);
    assert.equal(paraBase64Url(bytes.buffer), texto);
  });

  test('lerAtivacaoDoHash lê só o convite bem formado', () => {
    assert.equal(lerAtivacaoDoHash('#portao=aaa.bbb&ativar=ccc.ddd'), 'ccc.ddd');
    assert.equal(lerAtivacaoDoHash('#portao=aaa.bbb'), null);
    assert.equal(lerAtivacaoDoHash('#ativar=<script>'), null);
    assert.equal(lerAtivacaoDoHash(null), null);
  });

  test('suportaBiometria exige a API do navegador', () => {
    assert.equal(suportaBiometria({}), false);
    const credentials = { create() {}, get() {} };
    assert.equal(suportaBiometria({ PublicKeyCredential: function () {}, navigator: { credentials } }), true);
  });

  test('lembrete local é por reserva e sobrevive a armazenamento que falha', () => {
    const guardado = new Map();
    const armazenamento = {
      getItem: (k) => guardado.get(k) ?? null,
      setItem: (k, v) => guardado.set(k, v),
      removeItem: (k) => guardado.delete(k),
    };
    assert.equal(celularJaAtivado('aaa.bbb', armazenamento), false);
    lembrarAtivacao('aaa.bbb', true, armazenamento);
    assert.equal(celularJaAtivado('aaa.bbb', armazenamento), true);
    assert.equal(celularJaAtivado('outra.bbb', armazenamento), false);
    // O que fica guardado não contém a assinatura do link.
    assert.ok([...guardado.keys()].every((k) => !k.includes('bbb')));
    lembrarAtivacao('aaa.bbb', false, armazenamento);
    assert.equal(celularJaAtivado('aaa.bbb', armazenamento), false);

    const quebrado = {
      getItem() {
        throw new Error('bloqueado');
      },
      setItem() {
        throw new Error('bloqueado');
      },
    };
    assert.equal(celularJaAtivado('aaa.bbb', quebrado), false);
    assert.doesNotThrow(() => lembrarAtivacao('aaa.bbb', true, quebrado));
  });

  test('opções vencem antes do prazo do servidor (5 min)', () => {
    assert.ok(VALIDADE_OPCOES_MS < 5 * 60 * 1000);
    assert.equal(opcoesVencidas(null), true);
    assert.equal(opcoesVencidas(OPCOES, 1000 + VALIDADE_OPCOES_MS), false);
    assert.equal(opcoesVencidas(OPCOES, 1001 + VALIDADE_OPCOES_MS), true);
  });

  test('criação pede o próprio celular e biometria obrigatória', () => {
    const { publicKey } = montarCriacao(OPCOES, 'Maria de Teste', (n) => new Uint8Array(n));
    assert.deepEqual(publicKey.rp, { id: OPCOES.rpId, name: 'Cantinho da Dê' });
    assert.equal(publicKey.authenticatorSelection.authenticatorAttachment, 'platform');
    assert.equal(publicKey.authenticatorSelection.userVerification, 'required');
    assert.equal(publicKey.attestation, 'none');
    assert.deepEqual(publicKey.pubKeyCredParams.map((p) => p.alg), [-7, -257]);
    assert.equal(new TextDecoder().decode(publicKey.challenge), OPCOES.desafio);
    assert.equal(publicKey.user.displayName, 'Maria de Teste');
    assert.equal(publicKey.excludeCredentials.length, 1);
  });

  test('leitura limita às credenciais da reserva e exige biometria', () => {
    const { publicKey } = montarLeitura(OPCOES);
    assert.equal(publicKey.rpId, OPCOES.rpId);
    assert.equal(publicKey.userVerification, 'required');
    assert.equal(publicKey.allowCredentials.length, 1);
    assert.equal(paraBase64Url(publicKey.allowCredentials[0].id), OPCOES.credenciais[0]);
  });

  test('toda falha conhecida tem mensagem própria, em português', () => {
    const geral = mensagemErroBiometria('codigo_que_nao_existe');
    for (const codigo of ['sem_suporte', 'biometria_cancelada', 'cpf_nao_confere', 'ja_ativado', 'ativacao_invalida', 'celular_nao_ativado', 'desafio_invalido']) {
      assert.notEqual(mensagemErroBiometria(codigo), geral, codigo);
    }
    assert.match(mensagemErroPortao('biometria_necessaria'), /Face ID/);
    assert.match(mensagemErroPortao('falha_no_portao'), /Não foi possível abrir o portão/);
  });

  test('pedirOpcoes: sucesso, 429, resposta ruim e rede', async () => {
    const boa = await pedirOpcoes('aaa.bbb', 'ccc.ddd', async (url, init) => {
      assert.equal(url, '/api/passkey');
      assert.deepEqual(JSON.parse(init.body), { token: 'aaa.bbb', acao: 'opcoes', ativacao: 'ccc.ddd' });
      return json({ success: true, desafio: 'x.y', rpId: 'site', credenciais: ['a', 3], cadastrados: 2, ativados: 1, pessoas: [{ nome: 'x' }] });
    }, () => 42);
    assert.deepEqual(boa.opcoes, { desafio: 'x.y', rpId: 'site', rpNome: 'Cantinho da Dê', credenciais: ['a'], cadastrados: 2, ativados: 1, convite: null, em: 42 });

    assert.deepEqual(await pedirOpcoes('a.b', null, async () => new Response('', { status: 429 })), { ok: false, erro: 'muitas_tentativas' });
    assert.deepEqual(await pedirOpcoes('a.b', null, async () => json({ success: true })), { ok: false, erro: 'resposta_invalida' });
    assert.deepEqual(await pedirOpcoes('a.b', null, async () => json({ success: false, error: 'fora_do_periodo' }, 403)), { ok: false, erro: 'fora_do_periodo' });
    assert.deepEqual(await pedirOpcoes('a.b', null, async () => { throw new TypeError('caiu'); }), { ok: false, erro: 'falha_na_rede' });
  });

  test('assinarAbertura: sem credencial nem tenta; cancelamento vira erro claro', async () => {
    assert.deepEqual(await assinarAbertura({ ...OPCOES, credenciais: [] }, {}), { ok: false, erro: 'celular_nao_ativado' });
    const cancelou = { get: async () => { throw new DOMException('não', 'NotAllowedError'); } };
    assert.deepEqual(await assinarAbertura(OPCOES, cancelou), { ok: false, erro: 'biometria_cancelada' });
  });

  test('ativarCelular: cancelamento e aparelho que já tem a credencial', async () => {
    const base = { token: 'a.b', opcoes: OPCOES, quem: { cpf: '52998224725' }, fetchFn: async () => assert.fail('não devia chamar') };
    const cancelou = { create: async () => { throw new DOMException('não', 'NotAllowedError'); } };
    assert.deepEqual(await ativarCelular({ ...base, credenciais: cancelou }), { ok: false, erro: 'biometria_cancelada' });
    const repetido = { create: async () => { throw new DOMException('já', 'InvalidStateError'); } };
    assert.deepEqual(await ativarCelular({ ...base, credenciais: repetido }), { ok: false, erro: 'ja_ativado' });
  });

  test('pedirAbertura manda desafio e assinatura junto com o token', async () => {
    let corpo;
    const r = await pedirAbertura('aaa.bbb', async (_url, init) => {
      corpo = JSON.parse(init.body);
      return json({ success: true });
    }, { ok: true, desafio: 'x.y', passkey: { id: 'abc' } });
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(corpo, { token: 'aaa.bbb', desafio: 'x.y', passkey: { id: 'abc' } });
  });
});

// ── Navegador de mentira + servidor de verdade (handlers), de ponta a ponta ──

const sha256 = (dados) => createHash('sha256').update(dados).digest();

/** Faz o papel de navigator.credentials com um autenticador P-256 em memória. */
function criarNavegador(origem) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const id = randomBytes(20);
  const rpId = new URL(origem).hostname;
  const cliente = (type, challenge) =>
    Buffer.from(JSON.stringify({ type, challenge: paraBase64Url(challenge), origin: origem, crossOrigin: false }));
  const autenticador = (comCredencial) => {
    const cabecalho = Buffer.concat([sha256(rpId), Buffer.from([comCredencial ? 0x45 : 0x05]), Buffer.alloc(4)]);
    if (!comCredencial) return cabecalho;
    const tamanho = Buffer.alloc(2);
    tamanho.writeUInt16BE(id.length);
    return Buffer.concat([cabecalho, Buffer.alloc(16), tamanho, id]);
  };
  return {
    async create({ publicKey: pedido }) {
      const dadosCliente = cliente('webauthn.create', pedido.challenge);
      const dados = autenticador(true);
      return {
        rawId: id,
        response: {
          clientDataJSON: dadosCliente,
          getAuthenticatorData: () => dados,
          getPublicKey: () => publicKey.export({ format: 'der', type: 'spki' }),
          getPublicKeyAlgorithm: () => -7,
        },
      };
    },
    async get({ publicKey: pedido }) {
      const permitida = pedido.allowCredentials.some((c) => Buffer.from(c.id).equals(id));
      if (!permitida) throw new DOMException('nenhuma credencial deste aparelho', 'NotAllowedError');
      const dadosCliente = cliente('webauthn.get', pedido.challenge);
      const dados = autenticador(false);
      return {
        rawId: id,
        response: {
          clientDataJSON: dadosCliente,
          authenticatorData: dados,
          signature: sign('sha256', Buffer.concat([dados, sha256(dadosCliente)]), privateKey),
        },
      };
    },
  };
}

describe('passkey.js + servidor: ativar e abrir', () => {
  const ORIGEM = 'https://cantinho-da-de.netlify.app';
  const ENV = {
    GATE_LINK_SECRET: 'segredo-de-teste',
    SUPABASE_URL: 'https://projeto-falso.supabase.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'chave-falsa',
    TUYA_ACCESS_ID: 'id',
    TUYA_ACCESS_SECRET: 'segredo',
    TUYA_DEVICE_ID: 'aparelho',
    CASA_LAT: '0.000000',
    CASA_LNG: '-25.000000',
  };
  const PERIODO = { entrada: new Date('2026-12-17T17:00:00Z'), saida: new Date('2026-12-21T14:00:00Z') };
  const ID = reservaId(PERIODO);
  const TOKEN = criarToken(PERIODO, ENV.GATE_LINK_SECRET);
  const CPF = '52998224725';

  function montar() {
    const passkeys = [];
    const banco = async (endereco, init) => {
      const url = new URL(endereco);
      if (!String(endereco).startsWith(ENV.SUPABASE_URL)) {
        return String(endereco).includes('/token')
          ? json({ success: true, result: { access_token: 't', expire_time: 7200 } })
          : json({ success: true, result: true });
      }
      const tabela = url.pathname.split('/').pop();
      const filtro = (nome) => url.searchParams.get(nome)?.replace(/^eq\./, '');
      if (tabela === 'hospedes') {
        return json([{ nome: 'Maria de Teste', cpf: CPF }].filter((h) => !filtro('cpf') || h.cpf === filtro('cpf')));
      }
      if (tabela === 'passkey_tentativas') return init.method === 'POST' ? new Response(null, { status: 201 }) : json([]);
      if (init.method === 'POST') {
        passkeys.push(JSON.parse(init.body));
        return new Response(null, { status: 201 });
      }
      if (init.method === 'PATCH') return new Response(null, { status: 204 });
      return json(
        passkeys.filter(
          (k) =>
            (!filtro('credencial_id') || k.credencial_id === filtro('credencial_id')) &&
            (!filtro('cpf') || k.cpf === filtro('cpf')),
        ),
      );
    };
    const dependencias = { env: ENV, fetch: banco, agora: () => new Date('2026-12-18T12:00:00Z'), log: { info() {}, warn() {}, error() {} } };
    const rotas = {
      '/api/passkey': criarPasskey(dependencias),
      '/api/abrir-portao': criarPortao({ ...dependencias, esperar: async () => {} }),
    };
    // O `fetch` da página: caminho relativo → handler do servidor.
    const fetchDaPagina = (caminho, init) => rotas[caminho](new Request(`${ORIGEM}${caminho}`, init));
    return { fetchDaPagina, passkeys };
  }

  test('hóspede ativa o celular e abre; outro celular não abre', async () => {
    const { fetchDaPagina, passkeys } = montar();
    const celular = criarNavegador(ORIGEM);

    let { opcoes } = await pedirOpcoes(TOKEN, null, fetchDaPagina);
    assert.deepEqual([opcoes.cadastrados, opcoes.ativados], [1, 0]);

    // Só o CPF: o nome vem do servidor, e só para quem está na reserva.
    const quemE = await identificarHospede(TOKEN, CPF, fetchDaPagina);
    assert.deepEqual(quemE, { ok: true, nome: 'Maria de Teste', ativado: false });
    assert.deepEqual(await identificarHospede(TOKEN, '11144477735', fetchDaPagina), { ok: false, erro: 'cpf_nao_confere' });

    const ativacao = await ativarCelular({
      token: TOKEN,
      opcoes,
      quem: { cpf: CPF },
      nome: quemE.nome,
      credenciais: celular,
      fetchFn: fetchDaPagina,
    });
    assert.deepEqual(ativacao, { ok: true });
    assert.equal(passkeys.length, 1);
    assert.equal(passkeys[0].reserva_id, ID);

    ({ opcoes } = await pedirOpcoes(TOKEN, null, fetchDaPagina));
    assert.equal(opcoes.credenciais.length, 1);
    assert.equal((await identificarHospede(TOKEN, CPF, fetchDaPagina)).ativado, true);

    const assinatura = await assinarAbertura(opcoes, celular);
    assert.equal(assinatura.ok, true);
    assert.deepEqual(await pedirAbertura(TOKEN, fetchDaPagina, assinatura, { lat: 0.00018, lng: -25, precisao: 12 }), { ok: true });

    // Só o link, sem biometria: o servidor recusa.
    assert.deepEqual(await pedirAbertura(TOKEN, fetchDaPagina), { ok: false, erro: 'biometria_necessaria' });

    // Outro aparelho, com o mesmo link, não tem a credencial.
    const intruso = criarNavegador(ORIGEM);
    assert.deepEqual(await assinarAbertura(opcoes, intruso), { ok: false, erro: 'biometria_cancelada' });
  });

  test('CPF errado não ativa', async () => {
    const { fetchDaPagina, passkeys } = montar();
    const { opcoes } = await pedirOpcoes(TOKEN, null, fetchDaPagina);
    const r = await ativarCelular({
      token: TOKEN,
      opcoes,
      quem: { cpf: '11144477735' },
      credenciais: criarNavegador(ORIGEM),
      fetchFn: fetchDaPagina,
    });
    assert.deepEqual(r, { ok: false, erro: 'cpf_nao_confere' });
    assert.equal(passkeys.length, 0);
  });
});

describe('links.js: celulares ativados', () => {
  const APARELHO = { id: 'a1', reservaId: '1-2', nome: 'Maria de Teste', tipo: 'hospede', ativadoEm: '2026-12-07T15:00:00.000Z', ultimoUso: null };

  test('buscarCadastros traz os aparelhos e tolera resposta sem eles', async () => {
    const com = await buscarCadastros('s', async () => json({ success: true, reservas: [], aparelhos: [APARELHO, { lixo: true }] }));
    assert.deepEqual(com.aparelhos, [{ ...APARELHO, ultimoUso: '' }]);
    const sem = await buscarCadastros('s', async () => json({ success: true, reservas: [] }));
    assert.deepEqual(sem.aparelhos, []);
  });

  test('aparelhosDaReserva filtra pela reserva', () => {
    assert.deepEqual(aparelhosDaReserva([APARELHO, { ...APARELHO, id: 'a2', reservaId: '3-4' }], '1-2').map((a) => a.id), ['a1']);
    assert.deepEqual(aparelhosDaReserva(null, '1-2'), []);
  });

  test('detalhes dizem o tipo, quando ativou e se já abriu (horário de Brasília)', () => {
    assert.deepEqual(detalhesDoAparelho(APARELHO), ['Hóspede do cadastro', 'Ativado em 07/12 12:00', 'Ainda não abriu o portão']);
    const usado = detalhesDoAparelho({ ...APARELHO, tipo: 'convidado', ultimoUso: '2026-12-08T18:30:00.000Z' });
    assert.deepEqual(usado, ['Convidado por você (sem cadastro)', 'Ativado em 07/12 12:00', 'Abriu o portão pela última vez em 08/12 15:30']);
  });

  test('removerAparelho e pedirLinkDeAtivacao mandam a ação certa', async () => {
    const pedidos = [];
    const fetchFn = async (url, init) => {
      pedidos.push([url, JSON.parse(init.body)]);
      return json({ success: true, ativacao: 'ccc.ddd' });
    };
    assert.deepEqual(await removerAparelho('senha', 'a1', fetchFn), { ok: true });
    const link = await pedirLinkDeAtivacao('senha', { reservaId: '1-2', nome: 'Tia Ana', linkDoPortao: 'https://site/#portao=aaa.bbb' }, fetchFn);
    assert.deepEqual(link, { ok: true, link: 'https://site/#portao=aaa.bbb&ativar=ccc.ddd' });
    assert.deepEqual(pedidos, [
      ['/api/cadastros', { senha: 'senha', acao: 'remover-aparelho', aparelhoId: 'a1' }],
      ['/api/cadastros', { senha: 'senha', acao: 'link-ativacao', reservaId: '1-2', nome: 'Tia Ana' }],
    ]);
  });

  test('pedirLinkDeAtivacao recusa código estranho e repassa erro do servidor', async () => {
    const dados = { reservaId: '1-2', nome: 'Tia', linkDoPortao: 'https://site/#portao=a.b' };
    assert.deepEqual(await pedirLinkDeAtivacao('s', dados, async () => json({ success: true, ativacao: '<x>' })), { ok: false, erro: 'resposta_invalida' });
    assert.deepEqual(await pedirLinkDeAtivacao('s', dados, async () => json({ success: false, error: 'senha_invalida' }, 401)), { ok: false, erro: 'senha_invalida' });
    assert.notEqual(mensagemDeErroDoAparelho('senha_invalida'), mensagemDeErroDoAparelho('qualquer'));
  });
});

describe('marcação e estilo do Face ID', () => {
  test('a página do portão tem o painel de ativação com os ids que o script usa', () => {
    const html = ler('index.html');
    const script = ler('portao.js');
    for (const id of ['portao-ativar', 'portao-ativar-texto', 'portao-ativar-campos', 'portao-quem', 'portao-cpf', 'portao-ativar-botao', 'portao-ja-ativei', 'portao-trocar']) {
      assert.ok(html.includes(`id="${id}"`), `index.html sem #${id}`);
      assert.ok(script.includes(`#${id}`), `portao.js não usa #${id}`);
    }
    assert.match(html, /id="portao-cpf"[^>]*inputmode="numeric"/);
    assert.match(html, /id="portao-ativar"[^>]*hidden/);
  });

  test('campos com fonte de 16px (sem zoom no iPhone) e alvo de toque de 44px ou mais', () => {
    const css = ler('styles.css');
    const campo = css.slice(css.indexOf('.portao-campo {'), css.indexOf('}', css.indexOf('.portao-campo {')));
    assert.match(campo, /min-height: 48px/);
    assert.match(campo, /font: 400 1rem/);
    const link = css.slice(css.indexOf('.portao-link {'), css.indexOf('}', css.indexOf('.portao-link {')));
    assert.match(link, /min-height: 44px/);
  });
});
