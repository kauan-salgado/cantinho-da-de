import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  MAXIMO_PESSOAS,
  VALIDADE_ANTES_MS,
  cpfValido,
  mascararCpf,
  montarRegistro,
  reservaId,
  reservaIdValido,
  segredoCadastro,
  validarCadastro,
} from '../netlify/functions/lib/cadastro.mjs';
import { criarToken, validarToken } from '../netlify/functions/lib/token.mjs';

// CPFs de teste: só precisam ter os dígitos verificadores certos (não são de ninguém em especial).
const CPF_A = '52998224725';
const CPF_B = '11144477735';
const CPF_C = '12345678909';

const SEGREDO = 'segredo-de-teste';
const ENTRADA = new Date('2026-12-24T17:00:00Z');
const SAIDA = new Date('2026-12-27T14:00:00Z');

const corpoValido = (troca = {}) => ({
  responsavel: { nome: 'Maria da Silva', cpf: '529.982.247-25', whatsapp: '(61) 99999-0000', email: 'Maria@Exemplo.com ' },
  hospedes: [{ nome: 'João  de   Souza', cpf: CPF_B }],
  chegada: '15:30',
  placa: 'abc1d23',
  ocasiao: ' Aniversário  da  avó ',
  aceitaOfertas: false,
  aceitaTermos: true,
  ...troca,
});

describe('segredoCadastro', () => {
  test('é o HMAC-SHA256 de "cadastro" com o segredo do link, em hexadecimal', () => {
    const esperado = createHmac('sha256', SEGREDO).update('cadastro').digest('hex');
    assert.equal(segredoCadastro(SEGREDO), esperado);
    assert.notEqual(segredoCadastro(SEGREDO), SEGREDO);
    assert.notEqual(segredoCadastro(SEGREDO), segredoCadastro(`${SEGREDO}x`));
  });

  test('sem segredo, lança', () => {
    for (const ruim of ['', undefined, null, 123]) assert.throws(() => segredoCadastro(ruim), TypeError);
  });

  test('token do portão não confere com o segredo do cadastro, e vice-versa', () => {
    const durante = new Date('2026-12-25T12:00:00Z');
    const tokenPortao = criarToken({ entrada: ENTRADA, saida: SAIDA }, SEGREDO);
    const tokenCadastro = criarToken({ entrada: ENTRADA, saida: SAIDA }, segredoCadastro(SEGREDO));
    assert.notEqual(tokenPortao, tokenCadastro);
    assert.deepEqual(validarToken(tokenPortao, segredoCadastro(SEGREDO), durante), { ok: false, motivo: 'assinatura' });
    assert.deepEqual(validarToken(tokenCadastro, SEGREDO, durante), { ok: false, motivo: 'assinatura' });
    assert.equal(validarToken(tokenCadastro, segredoCadastro(SEGREDO), durante).ok, true);
  });

  test('a validade antes da entrada é de 400 dias', () => {
    assert.equal(VALIDADE_ANTES_MS, 400 * 24 * 60 * 60 * 1000);
  });
});

describe('reservaId', () => {
  test('"<entrada>-<saída>" em segundos', () => {
    assert.equal(reservaId({ entrada: ENTRADA, saida: SAIDA }), '1798131600-1798380000');
    assert.equal(reservaIdValido('1798131600-1798380000'), true);
  });
  test('datas inválidas lançam', () => {
    assert.throws(() => reservaId({ entrada: new Date('x'), saida: SAIDA }), TypeError);
    assert.throws(() => reservaId({ entrada: ENTRADA }), TypeError);
    assert.throws(() => reservaId(), TypeError);
  });
  test('reservaIdValido recusa tudo que não seja dois números com hífen', () => {
    for (const ruim of ['', '1-', '-2', '1-2-3', 'a-b', '1-2&x=1', '1-2 ', 12, null, undefined, '1'.repeat(13) + '-2']) {
      assert.equal(reservaIdValido(ruim), false, String(ruim));
    }
  });
});

describe('cpfValido', () => {
  test('aceita com e sem pontuação', () => {
    for (const bom of [CPF_A, '529.982.247-25', ' 529.982.247-25 ', CPF_B, '111.444.777-35', CPF_C]) {
      assert.equal(cpfValido(bom), true, bom);
    }
  });
  test('recusa dígito verificador errado', () => {
    for (const ruim of ['52998224724', '52998224735', '11144477734', '12345678900']) {
      assert.equal(cpfValido(ruim), false, ruim);
    }
  });
  test('recusa sequências iguais', () => {
    for (let d = 0; d <= 9; d += 1) assert.equal(cpfValido(String(d).repeat(11)), false);
  });
  test('recusa tamanho errado e o que não é texto', () => {
    for (const ruim of ['', '5299822472', '529982247255', 'abc', 52998224725, null, undefined, {}, '5'.repeat(40)]) {
      assert.equal(cpfValido(ruim), false, String(ruim));
    }
  });
});

describe('mascararCpf', () => {
  test('mostra só os dois últimos dígitos', () => {
    assert.equal(mascararCpf('12345678912'), '***.***.***-12');
    assert.equal(mascararCpf(CPF_A), '***.***.***-25');
  });
  test('entrada estranha não vaza nada', () => {
    for (const ruim of ['', '123', '529.982.247-25', null, undefined, 52998224725]) {
      assert.equal(mascararCpf(ruim), '***.***.***-**');
    }
  });
});

describe('validarCadastro: caminho feliz', () => {
  test('normaliza nomes, CPF, WhatsApp, e-mail, placa e ocasião', () => {
    assert.deepEqual(validarCadastro(corpoValido()), {
      ok: true,
      dados: {
        responsavel: { nome: 'Maria da Silva', cpf: CPF_A, whatsapp: '61999990000', email: 'maria@exemplo.com' },
        hospedes: [{ nome: 'João de Souza', cpf: CPF_B }],
        chegada: '15:30',
        placa: 'ABC1D23',
        ocasiao: 'Aniversário da avó',
        aceitaOfertas: false,
      },
    });
  });

  test('só o responsável, opcionais vazios ou ausentes', () => {
    const r = validarCadastro(corpoValido({ hospedes: [], chegada: '', placa: '', ocasiao: undefined, aceitaOfertas: true }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.dados.hospedes, []);
    assert.deepEqual([r.dados.chegada, r.dados.placa, r.dados.ocasiao, r.dados.aceitaOfertas], ['', '', '', true]);
  });

  test('não devolve nada além do que foi validado (campo extra é descartado)', () => {
    const r = validarCadastro(corpoValido({ token: 'x', acao: 'enviar', admin: true }));
    assert.deepEqual(Object.keys(r.dados).sort(), ['aceitaOfertas', 'chegada', 'hospedes', 'ocasiao', 'placa', 'responsavel']);
  });

  test('aceita 6 pessoas no total (responsável + 5)', () => {
    const cpfs = ['11144477735', '12345678909', '39053344705', '86288366757', '71428793860'];
    const hospedes = cpfs.map((cpf, i) => ({ nome: `Pessoa Numero ${'ABCDE'[i]}`, cpf }));
    const r = validarCadastro(corpoValido({ hospedes }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(1 + r.dados.hospedes.length, MAXIMO_PESSOAS);
  });
});

describe('validarCadastro: recusas, com o campo certo', () => {
  const resp = (troca) => corpoValido({ responsavel: { ...corpoValido().responsavel, ...troca } });
  const casos = {
    'corpo não é objeto': [null, 'responsavel'],
    'sem responsável': [corpoValido({ responsavel: undefined }), 'responsavel'],
    'responsável é lista': [corpoValido({ responsavel: [] }), 'responsavel'],
    'nome curto': [resp({ nome: 'Ana' }), 'responsavel.nome'],
    'nome com uma palavra só': [resp({ nome: 'Mariazinha' }), 'responsavel.nome'],
    'nome com 81 caracteres': [resp({ nome: `Maria ${'a'.repeat(75)}` }), 'responsavel.nome'],
    'nome que não é texto': [resp({ nome: 12345 }), 'responsavel.nome'],
    'nome com caractere de controle': [resp({ nome: 'Maria\u0000 da Silva' }), 'responsavel.nome'],
    'nome sem letras na segunda palavra': [resp({ nome: 'Maria 12345' }), 'responsavel.nome'],
    'CPF com dígito errado': [resp({ cpf: '529.982.247-24' }), 'responsavel.cpf'],
    'CPF de sequência igual': [resp({ cpf: '111.111.111-11' }), 'responsavel.cpf'],
    'CPF ausente': [resp({ cpf: undefined }), 'responsavel.cpf'],
    'WhatsApp com 9 dígitos': [resp({ whatsapp: '999990000' }), 'responsavel.whatsapp'],
    'WhatsApp com 14 dígitos': [resp({ whatsapp: '55619999900001' }), 'responsavel.whatsapp'],
    'WhatsApp que não é texto': [resp({ whatsapp: 61999990000 }), 'responsavel.whatsapp'],
    'e-mail sem arroba': [resp({ email: 'maria.exemplo.com' }), 'responsavel.email'],
    'e-mail sem domínio': [resp({ email: 'maria@exemplo' }), 'responsavel.email'],
    'e-mail com espaço': [resp({ email: 'maria silva@exemplo.com' }), 'responsavel.email'],
    'e-mail com 121 caracteres': [resp({ email: `${'a'.repeat(109)}@exemplo.com` }), 'responsavel.email'],
    'hospedes não é lista': [corpoValido({ hospedes: {} }), 'hospedes'],
    'hospedes ausente': [corpoValido({ hospedes: undefined }), 'hospedes'],
    '7 pessoas (responsável + 6)': [
      corpoValido({ hospedes: Array.from({ length: 6 }, () => ({ nome: 'João de Souza', cpf: CPF_B })) }),
      'hospedes',
    ],
    'hóspede que não é objeto': [corpoValido({ hospedes: ['João de Souza'] }), 'hospedes.0.nome'],
    'nome do 2º hóspede inválido': [
      corpoValido({ hospedes: [{ nome: 'João de Souza', cpf: CPF_B }, { nome: 'Zé', cpf: CPF_C }] }),
      'hospedes.1.nome',
    ],
    'CPF do 1º hóspede inválido': [corpoValido({ hospedes: [{ nome: 'João de Souza', cpf: '123' }] }), 'hospedes.0.cpf'],
    'CPF do hóspede igual ao do responsável': [
      corpoValido({ hospedes: [{ nome: 'João de Souza', cpf: '52998224725' }] }),
      'hospedes.0.cpf',
    ],
    'CPF repetido entre hóspedes (com pontuação diferente)': [
      corpoValido({ hospedes: [{ nome: 'João de Souza', cpf: CPF_B }, { nome: 'Ana de Souza', cpf: '111.444.777-35' }] }),
      'hospedes.1.cpf',
    ],
    'chegada 24:00': [corpoValido({ chegada: '24:00' }), 'chegada'],
    'chegada 9:30': [corpoValido({ chegada: '9:30' }), 'chegada'],
    'chegada que não é texto': [corpoValido({ chegada: 1530 }), 'chegada'],
    'placa com 11 caracteres': [corpoValido({ placa: 'ABCDEFGHIJK' }), 'placa'],
    'placa que não é texto': [corpoValido({ placa: 123 }), 'placa'],
    'ocasião com 81 caracteres': [corpoValido({ ocasiao: 'a'.repeat(81) }), 'ocasiao'],
    'aceitaOfertas ausente': [corpoValido({ aceitaOfertas: undefined }), 'aceitaOfertas'],
    'aceitaOfertas como texto': [corpoValido({ aceitaOfertas: 'true' }), 'aceitaOfertas'],
    'aceitaTermos falso': [corpoValido({ aceitaTermos: false }), 'aceitaTermos'],
    'aceitaTermos ausente': [corpoValido({ aceitaTermos: undefined }), 'aceitaTermos'],
    'aceitaTermos "true" (texto)': [corpoValido({ aceitaTermos: 'true' }), 'aceitaTermos'],
  };
  for (const [nome, [corpo, campo]] of Object.entries(casos)) {
    test(`${nome} → ${campo}`, () => {
      assert.deepEqual(validarCadastro(corpo), { ok: false, campo });
    });
  }

  test('limites exatos passam: nome com 5 e 80, placa com 10, ocasião com 80, e-mail com 120', () => {
    const r = validarCadastro(
      corpoValido({
        responsavel: { nome: `Ana ${'b'.repeat(76)}`, cpf: CPF_A, whatsapp: '6199999000', email: `${'a'.repeat(108)}@exemplo.com` },
        hospedes: [{ nome: 'Ana B', cpf: CPF_B }],
        placa: 'ABCDEFGHIJ',
        ocasiao: 'a'.repeat(80),
      }),
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.dados.responsavel.nome.length, 80);
    assert.equal(r.dados.responsavel.email.length, 120);
  });
});

describe('montarRegistro', () => {
  test('responsável primeiro; contato e ofertas só dele; datas em ISO', () => {
    const { dados } = validarCadastro(corpoValido({ aceitaOfertas: true }));
    const instante = new Date('2026-12-18T15:00:00Z');
    assert.deepEqual(montarRegistro(dados, { entrada: ENTRADA, saida: SAIDA }, instante), {
      id: '1798131600-1798380000',
      entrada: '2026-12-24T17:00:00.000Z',
      saida: '2026-12-27T14:00:00.000Z',
      chegada: '15:30',
      placa: 'ABC1D23',
      ocasiao: 'Aniversário da avó',
      enviado_em: '2026-12-18T15:00:00.000Z',
      hospedes: [
        {
          nome: 'Maria da Silva',
          cpf: CPF_A,
          responsavel: true,
          whatsapp: '61999990000',
          email: 'maria@exemplo.com',
          aceita_ofertas: true,
          consentimento_em: '2026-12-18T15:00:00.000Z',
        },
        {
          nome: 'João de Souza',
          cpf: CPF_B,
          responsavel: false,
          whatsapp: null,
          email: null,
          aceita_ofertas: false,
          consentimento_em: '2026-12-18T15:00:00.000Z',
        },
      ],
    });
  });
});

describe('placas de mais de um carro', () => {
  const placaDe = (placa) => validarCadastro(corpoValido({ placa }));

  test('aceita várias placas e padroniza cada uma', () => {
    assert.equal(placaDe('abc1d23, xyz-9k88').dados.placa, 'ABC1D23, XYZ9K88');
    assert.equal(placaDe('ABC 1234 / def5g67; abc1234').dados.placa, 'ABC1234, DEF5G67');
    assert.equal(placaDe(' , ').dados.placa, '');
  });

  test('recusa mais de 4 carros, placa longa demais ou com símbolo', () => {
    for (const placa of ['A1, B2, C3, D4, E5', 'ABCDEFGHIJK, ABC1D23', 'ABC1D23, <b>', 'X'.repeat(61)]) {
      assert.deepEqual(placaDe(placa), { ok: false, campo: 'placa' });
    }
  });
});
