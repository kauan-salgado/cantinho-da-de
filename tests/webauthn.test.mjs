import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  VALIDADE_ATIVACAO_MS,
  VALIDADE_DESAFIO_MS,
  criarAtivacao,
  criarDesafio,
  desafioValido,
  lerAtivacao,
  verificarAssinatura,
  verificarRegistro,
} from '../netlify/functions/lib/webauthn.mjs';
import { criarAutenticador } from './apoio/autenticador.mjs';

const SEGREDO = 'segredo-de-teste-do-link-do-portao';
const RESERVA = '1796662800-1797256800';
const ORIGEM = 'https://cantinho-da-de.netlify.app';
const AGORA = new Date('2026-12-08T15:00:00Z');
const depois = (ms) => new Date(AGORA.getTime() + ms);

const novoDesafio = () => criarDesafio({ reservaId: RESERVA, agora: AGORA, segredo: SEGREDO });

describe('desafio', () => {
  it('vale para a mesma reserva dentro do prazo', () => {
    const desafio = novoDesafio();
    assert.equal(desafioValido(desafio, { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO }), true);
    assert.equal(
      desafioValido(desafio, { reservaId: RESERVA, agora: depois(VALIDADE_DESAFIO_MS), segredo: SEGREDO }),
      true,
    );
  });

  it('não vale depois do prazo', () => {
    const agora = depois(VALIDADE_DESAFIO_MS + 1);
    assert.equal(desafioValido(novoDesafio(), { reservaId: RESERVA, agora, segredo: SEGREDO }), false);
  });

  it('não vale para outra reserva nem com outro segredo', () => {
    const desafio = novoDesafio();
    assert.equal(desafioValido(desafio, { reservaId: '1-2', agora: AGORA, segredo: SEGREDO }), false);
    assert.equal(desafioValido(desafio, { reservaId: RESERVA, agora: AGORA, segredo: 'outro' }), false);
  });

  it('recusa texto adulterado ou que não é desafio', () => {
    const desafio = novoDesafio();
    const adulterado = `${desafio.slice(0, 5)}X${desafio.slice(6)}`;
    for (const ruim of [adulterado, '', 'abc', null, 42, {}, `${desafio}.x`]) {
      assert.equal(desafioValido(ruim, { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO }), false);
    }
  });

  it('cada desafio é diferente', () => {
    assert.notEqual(novoDesafio(), novoDesafio());
  });

  it('um código de ativação não serve como desafio', () => {
    const ativacao = criarAtivacao({ reservaId: RESERVA, rotulo: 'Tia', agora: AGORA, segredo: SEGREDO });
    assert.equal(desafioValido(ativacao, { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO }), false);
  });
});

describe('link de ativação', () => {
  const nova = (rotulo = 'Tia Ana') => criarAtivacao({ reservaId: RESERVA, rotulo, agora: AGORA, segredo: SEGREDO });

  it('devolve código e rótulo para a reserva certa', () => {
    const lida = lerAtivacao(nova(), { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO });
    assert.equal(lida.rotulo, 'Tia Ana');
    assert.match(lida.codigo, /^[A-Za-z0-9_-]{16,64}$/);
  });

  it('cada link tem um código próprio', () => {
    const a = lerAtivacao(nova(), { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO });
    const b = lerAtivacao(nova(), { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO });
    assert.notEqual(a.codigo, b.codigo);
  });

  it('expira, e não vale para outra reserva', () => {
    const ativacao = nova();
    const vencido = depois(VALIDADE_ATIVACAO_MS + 1);
    assert.equal(lerAtivacao(ativacao, { reservaId: RESERVA, agora: vencido, segredo: SEGREDO }), null);
    assert.equal(lerAtivacao(ativacao, { reservaId: '1-2', agora: AGORA, segredo: SEGREDO }), null);
  });

  it('um desafio não serve como ativação', () => {
    assert.equal(lerAtivacao(novoDesafio(), { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO }), null);
  });

  it('corta rótulo comprido', () => {
    const lida = lerAtivacao(nova('x'.repeat(200)), { reservaId: RESERVA, agora: AGORA, segredo: SEGREDO });
    assert.equal(lida.rotulo.length, 80);
  });
});

describe('verificarRegistro', () => {
  it('aceita o registro de um celular e devolve a chave', () => {
    const celular = criarAutenticador({ origem: ORIGEM });
    const desafio = novoDesafio();
    const r = verificarRegistro({ credencial: celular.registrar(desafio), desafio, origem: ORIGEM });
    assert.deepEqual(r, {
      ok: true,
      credencialId: celular.id,
      chavePublica: celular.chavePublica,
      algoritmo: -7,
    });
  });

  const casos = {
    'desafio de outro pedido': [{}, 'desafio', true],
    'feito em outro site': [{ cliente: { origin: 'https://site-falso.example' } }, 'origem'],
    'dentro de moldura de outro site': [{ cliente: { crossOrigin: true } }, 'origem'],
    'tipo de autenticação em vez de registro': [{ tipo: 'webauthn.get' }, 'tipo'],
    'autenticador de outro domínio': [{ autenticador: { rpId: 'outro.example' } }, 'rp'],
    'sem biometria conferida': [{ autenticador: { bits: 0x01 } }, 'sem_biometria'],
    'sem presença': [{ autenticador: { bits: 0x04 } }, 'sem_presenca'],
    'identificador diferente do gravado': [{ autenticador: { idGravado: Buffer.alloc(20, 7) } }, 'credencial'],
    'algoritmo fora da lista': [{ campos: { alg: -8 } }, 'algoritmo'],
    'chave que não é chave': [{ campos: { publicKey: Buffer.alloc(91, 1).toString('base64url') } }, 'chave'],
    'campo faltando': [{ campos: { clientDataJSON: undefined } }, 'malformado'],
    'campo que não é base64url': [{ campos: { authenticatorData: 'a+b/c=' } }, 'malformado'],
  };
  for (const [nome, [mudar, motivo, outroDesafio]] of Object.entries(casos)) {
    it(`recusa: ${nome}`, () => {
      const celular = criarAutenticador({ origem: ORIGEM });
      const desafio = novoDesafio();
      const credencial = celular.registrar(outroDesafio ? novoDesafio() : desafio, mudar);
      assert.deepEqual(verificarRegistro({ credencial, desafio, origem: ORIGEM }), { ok: false, motivo });
    });
  }

  it('recusa o que não é objeto', () => {
    for (const ruim of [null, undefined, 'x', 3]) {
      assert.equal(verificarRegistro({ credencial: ruim, desafio: novoDesafio(), origem: ORIGEM }).ok, false);
    }
  });
});

describe('verificarAssinatura', () => {
  const pedido = (celular, desafio, mudar) => ({
    resposta: celular.assinar(desafio, mudar),
    desafio,
    origem: ORIGEM,
    chavePublica: celular.chavePublica,
    algoritmo: -7,
  });

  it('aceita a assinatura do celular ativado', () => {
    const celular = criarAutenticador({ origem: ORIGEM });
    assert.deepEqual(verificarAssinatura(pedido(celular, novoDesafio())), { ok: true });
  });

  it('recusa a assinatura de outro celular', () => {
    const dono = criarAutenticador({ origem: ORIGEM });
    const intruso = criarAutenticador({ origem: ORIGEM });
    const desafio = novoDesafio();
    const r = verificarAssinatura({ ...pedido(intruso, desafio), chavePublica: dono.chavePublica });
    assert.deepEqual(r, { ok: false, motivo: 'assinatura' });
  });

  it('recusa assinatura reaproveitada em outro desafio', () => {
    const celular = criarAutenticador({ origem: ORIGEM });
    const antiga = celular.assinar(novoDesafio());
    const r = verificarAssinatura({ ...pedido(celular, novoDesafio()), resposta: antiga });
    assert.deepEqual(r, { ok: false, motivo: 'desafio' });
  });

  const casos = {
    'feita em outro site': [{ cliente: { origin: 'https://site-falso.example' } }, 'origem'],
    'tipo de registro em vez de autenticação': [{ tipo: 'webauthn.create' }, 'tipo'],
    'autenticador de outro domínio': [{ autenticador: { rpId: 'outro.example' } }, 'rp'],
    'sem biometria (só toque)': [{ autenticador: { bits: 0x01 } }, 'sem_biometria'],
    'assinatura trocada': [{ campos: { signature: Buffer.alloc(70, 3).toString('base64url') } }, 'assinatura'],
    'sem assinatura': [{ campos: { signature: '' } }, 'malformado'],
  };
  for (const [nome, [mudar, motivo]] of Object.entries(casos)) {
    it(`recusa: ${nome}`, () => {
      const celular = criarAutenticador({ origem: ORIGEM });
      assert.deepEqual(verificarAssinatura(pedido(celular, novoDesafio(), mudar)), { ok: false, motivo });
    });
  }

  it('recusa dados adulterados depois de assinados', () => {
    const celular = criarAutenticador({ origem: ORIGEM });
    const desafio = novoDesafio();
    const boa = celular.assinar(desafio);
    const outra = celular.assinar(desafio, { autenticador: { bits: 0x01 | 0x04 | 0x08 } });
    const r = verificarAssinatura({
      ...pedido(celular, desafio),
      resposta: { ...boa, authenticatorData: outra.authenticatorData },
    });
    assert.deepEqual(r, { ok: false, motivo: 'assinatura' });
  });

  it('recusa chave do banco ilegível ou algoritmo que não bate', () => {
    const celular = criarAutenticador({ origem: ORIGEM });
    const base = pedido(celular, novoDesafio());
    assert.equal(verificarAssinatura({ ...base, chavePublica: 'AAAA' }).motivo, 'chave');
    assert.equal(verificarAssinatura({ ...base, algoritmo: -257 }).motivo, 'chave');
    assert.equal(verificarAssinatura({ ...base, chavePublica: null }).motivo, 'malformado');
  });
});
