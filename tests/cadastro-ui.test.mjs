import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cpfValido,
  enviarCadastro,
  formatarEstadia,
  lerTokenDoHash,
  mascararCpf,
  montarCorpo,
  traduzirErro,
  validarCampo,
  validarFormulario,
  verReserva,
  lerGuia,
} from '../cadastro.js';
import {
  casarCadastros,
  detalhesDaChegada,
  detalhesDaPessoa,
  formatarCpf,
  nomesParaPortaria,
  situacaoDoCadastro,
} from '../links.js';
import { validarCadastro } from '../netlify/functions/lib/cadastro.mjs';

const ler = (arquivo) => readFileSync(new URL(`../${arquivo}`, import.meta.url), 'utf8');

const VALORES = Object.freeze({
  pessoas: [
    { nome: 'Maria  de Teste', cpf: '529.982.247-25', whatsapp: '(61) 99999-0000', email: ' Maria@Exemplo.invalid ' },
    { nome: 'João de Teste', cpf: '11144477735' },
  ],
  chegada: '',
  placa: 'abc1d23',
  ocasiao: '',
  aceitaTermos: true,
  aceitaOfertas: false,
});

const resposta = (corpo, status = 200) => async () => new Response(JSON.stringify(corpo), { status });

test('o token do cadastro só é lido de #reserva=', () => {
  assert.equal(lerTokenDoHash('#reserva=aaa.bbb'), 'aaa.bbb');
  assert.equal(lerTokenDoHash('#portao=aaa.bbb'), null);
  assert.equal(lerTokenDoHash('#reserva=<script>'), null);
});

test('CPF: máscara e dígitos verificadores', () => {
  assert.equal(mascararCpf('52998224725'), '529.982.247-25');
  assert.equal(cpfValido('529.982.247-25'), true);
  assert.equal(cpfValido('529.982.247-26'), false);
  assert.equal(cpfValido('111.111.111-11'), false);
  assert.equal(validarCampo('cpf', '52998224725'), null);
  assert.equal(typeof validarCampo('cpf', '123'), 'string');
});

test('formulário válido não tem erros; inválido aponta os campos no formato da API', () => {
  assert.deepEqual(validarFormulario(VALORES), []);
  const erros = validarFormulario({
    ...VALORES,
    aceitaTermos: false,
    pessoas: [{ ...VALORES.pessoas[0], cpf: '1' }],
  });
  assert.deepEqual(erros.map((e) => e.campo), ['responsavel.cpf', 'aceitaTermos']);
});

test('o corpo montado pela tela passa na validação do servidor', () => {
  const corpo = montarCorpo('aaa.bbb', VALORES);
  assert.deepEqual(corpo.responsavel, {
    nome: 'Maria de Teste',
    cpf: '52998224725',
    whatsapp: '61999990000',
    email: 'maria@exemplo.invalid',
  });
  assert.deepEqual([corpo.acao, corpo.placa, corpo.aceitaTermos], ['enviar', 'ABC1D23', true]);
  assert.equal(validarCadastro(corpo).ok, true);
});

test('erro da API vira mensagem e foco no campo certo', () => {
  assert.equal(traduzirErro('dados_invalidos', 'hospedes.0.cpf').idFoco, 'cadastro-pessoa-1-cpf');
  assert.equal(traduzirErro('dados_invalidos', 'responsavel.email').idFoco, 'cadastro-pessoa-0-email');
  const vencido = traduzirErro('fora_do_periodo');
  assert.equal(vencido.idFoco, null);
  assert.match(vencido.mensagem, /anfitriã/);
});

test('datas da reserva saem no horário de Brasília', () => {
  const estadia = formatarEstadia({ entrada: '2026-12-10T17:00:00.000Z', saida: '2026-12-12T14:00:00.000Z' });
  assert.equal(estadia, 'qui, 10/12 às 14h → sáb, 12/12 às 11h');
});

test('verReserva recusa resposta fora do formato e trata rede e 429', async () => {
  const boa = { success: true, reserva: { entrada: 'a', saida: 'b' }, enviado: true, nomes: ['Maria de Teste'] };
  assert.deepEqual((await verReserva('t', resposta(boa))).nomes, ['Maria de Teste']);
  assert.equal((await verReserva('t', resposta({ success: true, nomes: 'x' }))).ok, false);
  assert.equal((await verReserva('t', resposta({ success: false, error: 'token_invalido' }, 401))).erro, 'token_invalido');
  const semRede = await verReserva('t', async () => {
    throw new Error('offline');
  });
  assert.equal(semRede.ok, false);
});

test('enviarCadastro manda POST para /api/pre-checkin', async () => {
  let pedido;
  const corpo = montarCorpo('aaa.bbb', VALORES);
  const r = await enviarCadastro(corpo, async (url, init) => {
    pedido = { url, init };
    return new Response(JSON.stringify({ success: true, total: 2 }));
  });
  assert.deepEqual(r, { ok: true, total: 2, guia: '/' });
  assert.equal(pedido.url, '/api/pre-checkin');
  assert.equal(pedido.init.method, 'POST');
  assert.equal(JSON.parse(pedido.init.body).token, 'aaa.bbb');
});

test('página do cadastro: sem innerHTML, botão com aria-disabled, textos do contrato', () => {
  const js = ler('cadastro.js');
  const html = ler('cadastro.html');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(js, /\.disabled\s*=/);
  assert.match(js, /aria-disabled/);
  assert.match(html, /Confirmo que os dados são verdadeiros e autorizo o uso para o controle de acesso e o registro da hospedagem\./);
  assert.match(html, /Quero receber novidades e ofertas do Cantinho da Dê pelo WhatsApp\./);
  assert.match(html, /id="cadastro-termos"/);
  assert.doesNotMatch(html, /Airbnb/i);
  assert.doesNotMatch(js, /Airbnb/i);
});

test('lista do anfitrião: casa cadastros por reserva e monta os textos', () => {
  const cadastro = {
    reservaId: '1-2',
    chegada: '15:30',
    placa: 'ABC1D23',
    ocasiao: '',
    pessoas: [
      { nome: 'Maria de Teste', cpf: '52998224725', responsavel: true, whatsapp: '61999990000', email: 'm@x.invalid', aceitaOfertas: true },
      { nome: 'João de Teste', cpf: '11144477735', responsavel: false, whatsapp: '', email: '' },
    ],
  };
  const { reservas, orfaos } = casarCadastros([{ reservaId: '1-2' }, { reservaId: '3-4' }], [cadastro]);
  assert.deepEqual([reservas[0].cadastro, reservas[1].cadastro, orfaos], [cadastro, null, []]);
  assert.equal(situacaoDoCadastro(cadastro), '2 pessoas cadastradas');
  assert.equal(situacaoDoCadastro(null), 'Sem cadastro');
  assert.equal(nomesParaPortaria(cadastro), 'Maria de Teste\nJoão de Teste');
  assert.equal(formatarCpf('52998224725'), '529.982.247-25');
  assert.deepEqual(detalhesDaPessoa(cadastro.pessoas[0]), [
    'CPF 529.982.247-25',
    'Responsável · WhatsApp 61999990000 · m@x.invalid · aceita ofertas',
  ]);
  assert.equal(detalhesDaChegada(cadastro), 'Chegada 15:30 · Placa ABC1D23');
});

test('página privada continua sem innerHTML e sem guardar a senha', () => {
  const js = ler('links.js');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(js, /localStorage|sessionStorage/);
});

test('placas: a tela lê e envia mais de um carro como o servidor espera', async () => {
  const { lerPlacas, MAXIMO_CARROS } = await import('../cadastro.js');
  assert.deepEqual(lerPlacas('abc-1234, xyz9k88'), ['ABC1234', 'XYZ9K88']);
  assert.equal(MAXIMO_CARROS, 4);
  const valores = { ...VALORES, placa: 'abc1d23, xyz-9k88' };
  assert.deepEqual(validarFormulario(valores), []);
  const corpo = montarCorpo('aaa.bbb', valores);
  assert.equal(corpo.placa, 'ABC1D23, XYZ9K88');
  assert.equal(validarCadastro(corpo).dados.placa, 'ABC1D23, XYZ9K88');
  assert.deepEqual(validarFormulario({ ...VALORES, placa: 'A1,B2,C3,D4,E5' }).map((e) => e.campo), ['placa']);
  assert.equal(detalhesDaChegada({ placa: 'ABC1D23, XYZ9K88' }), 'Placas ABC1D23, XYZ9K88');
  assert.match(ler('cadastro.html'), /Mais de um carro\?/);
});

// ── Limite de pessoas por reserva ──
{
  const { lerLimite, mensagemDoLimite, textoDoLimite, tituloDasPessoas, validarFormulario: validar, verReserva: ver } =
    await import('../cadastro.js');
  const { test: t } = await import('node:test');
  const { default: a } = await import('node:assert/strict');

  t('limite: o que vem estranho do servidor vira 6', () => {
    a.deepEqual([lerLimite(10), lerLimite(undefined), lerLimite(0), lerLimite(31), lerLimite('10')], [10, 6, 6, 6, 6]);
  });

  t('limite: textos acompanham o limite da reserva', () => {
    a.equal(textoDoLimite(6), 'Até 6 pessoas, contando você.');
    a.equal(textoDoLimite(10), 'Até 10 pessoas, contando você.');
    a.equal(tituloDasPessoas(6), 'Quem vai dormir');
    a.equal(tituloDasPessoas(10), 'Quem vai estar na casa');
    a.match(mensagemDoLimite(10), /até 10 pessoas/);
  });

  t('limite: validarFormulario usa o limite da reserva', () => {
    const pessoas = Array.from({ length: 7 }, () => ({ nome: '', cpf: '' }));
    const excesso = (opcoes) => validar({ pessoas, aceitaTermos: true }, opcoes).filter((e) => e.campo === 'hospedes');
    a.equal(excesso().length, 1);
    a.equal(excesso({ maximoPessoas: 10 }).length, 0);
  });

  t('limite: verReserva devolve o limite da reserva', async () => {
    const corpo = { success: true, reserva: { entrada: '2026-12-08T17:00:00.000Z', saida: '2026-12-09T14:00:00.000Z' }, enviado: false, nomes: [] };
    const com = (extra) => async () => new Response(JSON.stringify({ ...corpo, ...extra }));
    a.equal((await ver('t', com({ limitePessoas: 10 }))).limitePessoas, 10);
    a.equal((await ver('t', com({}))).limitePessoas, 6);
  });
}

test('guia com portão só é aceito no formato do link; o resto vira o guia simples', async () => {
  assert.equal(lerGuia('/#portao=abc_DEF-1.xyz'), '/#portao=abc_DEF-1.xyz');
  for (const ruim of [undefined, null, 7, '', 'https://exemplo.invalid/#portao=a.b', '//exemplo.invalid/#portao=a.b', '/#portao=a', 'javascript:alert(1)']) {
    assert.equal(lerGuia(ruim), '/');
  }
  const corpo = { success: true, total: 2, guia: '/#portao=aaa.bbb' };
  const r = await enviarCadastro(montarCorpo('aaa.bbb', VALORES), async () => new Response(JSON.stringify(corpo)));
  assert.equal(r.guia, '/#portao=aaa.bbb');
  const visto = await verReserva('t', async () => new Response(JSON.stringify({
    success: true, reserva: { entrada: 'a', saida: 'b' }, enviado: true, nomes: ['Maria de Teste'], guia: '/#portao=aaa.bbb',
  })));
  assert.equal(visto.guia, '/#portao=aaa.bbb');
});
