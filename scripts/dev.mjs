// Servidor local SIMULADO para ver as telas do pré-check-in funcionando, sem nada real:
//   node scripts/dev.mjs [porta]        (porta padrão: 8099)
//
// - Serve só os arquivos .html, .js e .css da RAIZ do projeto (nada de pastas, .env etc.).
// - Monta /api/pre-checkin, /api/cadastros e /api/links-do-portao com os mesmos handlers
//   que vão para o Netlify, mas com ambiente FALSO definido aqui embaixo.
// - O "Supabase" é uma lista em memória e o "calendário do Airbnb" são duas reservas
//   inventadas: os dois são um `fetch` falso. Qualquer outra chamada de rede é recusada.
// - Não lê o .env e não fala com a internet. Fechou o servidor, os cadastros somem.
// - /api/abrir-portao NÃO é montado: daqui não se chega perto do portão de verdade.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarHandler as criarPreCheckin } from '../netlify/functions/pre-checkin.mjs';
import { criarHandler as criarCadastros } from '../netlify/functions/cadastros.mjs';
import { criarHandler as criarLinks } from '../netlify/functions/links-do-portao.mjs';
import { criarToken, instanteEmSaoPaulo } from '../netlify/functions/lib/token.mjs';
import { segredoCadastro } from '../netlify/functions/lib/cadastro.mjs';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORTA_PADRAO = 8099;
const ENDERECO = '127.0.0.1';
const TAMANHO_MAXIMO_PEDIDO = 64 * 1024;
const DIA_MS = 24 * 60 * 60 * 1000;

/** Tudo inventado. Nenhum destes valores existe fora deste arquivo. */
export const ENV_FALSO = Object.freeze({
  GATE_LINK_SECRET: 'segredo-falso-do-link-so-para-o-dev-local',
  GATE_ADMIN_SECRET: 'senha-de-teste-local-123',
  AIRBNB_ICAL_URL: 'https://calendario.falso.invalid/dev.ics',
  SUPABASE_URL: 'https://supabase.falso.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'chave-falsa-de-servico-so-para-o-dev-local',
});

const TIPOS = Object.freeze({
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
});
// Um nome de arquivo simples, direto na raiz: sem barra, sem "..", sem ponto no começo.
const RE_ESTATICO = /^\/([A-Za-z0-9_-]+\.(html|js|css))$/;

const json = (corpo, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });

/** Duas reservas inventadas: daqui a 3 dias (2 noites) e daqui a 10 dias (3 noites). */
export function reservasFalsas(agora = new Date()) {
  const hoje = new Date(agora.getTime() - 3 * 60 * 60 * 1000); // dia em Brasília (UTC−3)
  const dia = (mais) =>
    new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()) + mais * DIA_MS)
      .toISOString()
      .slice(0, 10);
  return [
    { entrada: dia(3), saida: dia(5) },
    { entrada: dia(10), saida: dia(13) },
  ];
}

function calendarioFalso(agora) {
  const semTraco = (data) => data.replaceAll('-', '');
  const eventos = reservasFalsas(agora).flatMap(({ entrada, saida }) => [
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${semTraco(entrada)}`,
    `DTEND;VALUE=DATE:${semTraco(saida)}`,
    'SUMMARY:Reserved',
    'END:VEVENT',
  ]);
  return `${['BEGIN:VCALENDAR', 'VERSION:2.0', ...eventos, 'END:VCALENDAR'].join('\r\n')}\r\n`;
}

// "a,b(c,d),e" → ["a", "b(c,d)", "e"]
function separarSelect(texto) {
  const partes = [];
  let nivel = 0;
  let atual = '';
  for (const c of texto) {
    if (c === '(') nivel += 1;
    if (c === ')') nivel -= 1;
    if (c === ',' && nivel === 0) {
      partes.push(atual);
      atual = '';
    } else atual += c;
  }
  return atual ? [...partes, atual] : partes;
}

const escolher = (linha, colunas) =>
  colunas.includes('*') ? { ...linha } : Object.fromEntries(colunas.map((c) => [c, linha[c] ?? null]));

function aplicarSelect(reserva, select) {
  const partes = separarSelect(select || '*');
  const embutido = partes.find((p) => p.startsWith('hospedes('));
  const colunas = partes.filter((p) => p !== embutido);
  const { hospedes, ...linha } = reserva;
  const saida = escolher(linha, colunas);
  if (!embutido) return saida;
  const colunasDasPessoas = embutido.slice('hospedes('.length, -1).split(',');
  return { ...saida, hospedes: hospedes.map((h) => escolher(h, colunasDasPessoas)) };
}

/**
 * Um Supabase de mentira, em memória, com a cara do PostgREST só no que lib/supabase.mjs usa:
 * POST rpc/registrar_pre_checkin, GET reservas (select, id=eq., saida=gte.) e DELETE reservas.
 */
export function criarSupabaseFalso({ url, chave }) {
  const reservas = new Map();
  const base = `${url}/rest/v1/`;

  function registrar(p) {
    const pessoas = p?.hospedes;
    if (typeof p?.id !== 'string' || !/^\d{1,12}-\d{1,12}$/.test(p.id)) return json({ code: '22023' }, 400);
    if (!Array.isArray(pessoas) || pessoas.length < 1 || pessoas.length > 6) return json({ code: '22023' }, 400);
    if (new Set(pessoas.map((h) => h.cpf)).size !== pessoas.length) return json({ code: '23505' }, 409);
    const criadoEm = new Date().toISOString();
    reservas.set(p.id, {
      id: p.id,
      entrada: p.entrada,
      saida: p.saida,
      chegada: p.chegada ?? '',
      placa: p.placa ?? '',
      ocasiao: p.ocasiao ?? '',
      enviado_em: p.enviado_em,
      hospedes: pessoas.map((h, i) => ({
        id: `falso-${p.id}-${i + 1}`,
        reserva_id: p.id,
        ordem: i + 1,
        nome: h.nome,
        cpf: h.cpf,
        responsavel: h.responsavel === true,
        whatsapp: h.whatsapp || null,
        email: h.email || null,
        aceita_ofertas: h.aceita_ofertas === true,
        consentimento_em: h.consentimento_em,
        criado_em: criadoEm,
      })),
    });
    return json(pessoas.length);
  }

  function filtrar(consulta) {
    const id = consulta.get('id');
    const saida = consulta.get('saida');
    return [...reservas.values()]
      .filter((r) => !id || `eq.${r.id}` === id)
      .filter((r) => !saida || new Date(r.saida) >= new Date(saida.replace(/^gte\./, '')))
      .sort((a, b) => String(a.entrada).localeCompare(String(b.entrada)));
  }

  async function fetchFalso(endereco, init = {}) {
    const alvo = String(endereco);
    if (!alvo.startsWith(base)) throw new TypeError('rede bloqueada no dev local');
    const cabecalhos = new Headers(init.headers);
    if (cabecalhos.get('apikey') !== chave || cabecalhos.get('authorization') !== `Bearer ${chave}`) {
      return json({ code: 'PGRST301' }, 401);
    }
    const { pathname, searchParams } = new URL(alvo);
    const recurso = pathname.slice('/rest/v1/'.length);
    const metodo = (init.method ?? 'GET').toUpperCase();

    if (recurso === 'rpc/registrar_pre_checkin' && metodo === 'POST') {
      return registrar(JSON.parse(init.body ?? '{}').p);
    }
    if (recurso === 'reservas' && metodo === 'GET') {
      return json(filtrar(searchParams).map((r) => aplicarSelect(r, searchParams.get('select'))));
    }
    if (recurso === 'reservas' && metodo === 'DELETE') {
      if (!searchParams.get('id')) return json({ code: '21000' }, 400); // DELETE sem filtro
      for (const r of filtrar(searchParams)) reservas.delete(r.id);
      return new Response(null, { status: 204 });
    }
    return json({ code: 'PGRST205' }, 404);
  }

  return { fetch: fetchFalso, reservas };
}

/** O único `fetch` que os handlers recebem aqui: calendário falso, Supabase falso, e mais nada. */
export function criarRedeFalsa({ env = ENV_FALSO, agora = () => new Date() } = {}) {
  const banco = criarSupabaseFalso({ url: env.SUPABASE_URL, chave: env.SUPABASE_SERVICE_ROLE_KEY });
  const fetchFalso = async (endereco, init) => {
    const alvo = String(endereco);
    if (alvo === env.AIRBNB_ICAL_URL) {
      return new Response(calendarioFalso(agora()), { headers: { 'content-type': 'text/calendar' } });
    }
    if (alvo.startsWith(`${env.SUPABASE_URL}/`)) return banco.fetch(alvo, init);
    throw new TypeError('rede bloqueada no dev local');
  };
  return { fetch: fetchFalso, banco };
}

async function lerCorpo(pedido) {
  const pedacos = [];
  let total = 0;
  for await (const pedaco of pedido) {
    total += pedaco.length;
    if (total > TAMANHO_MAXIMO_PEDIDO) return null;
    pedacos.push(pedaco);
  }
  return Buffer.concat(pedacos);
}

async function enviarResposta(resposta, saida) {
  const cabecalhos = Object.fromEntries(resposta.headers);
  saida.writeHead(resposta.status, cabecalhos);
  saida.end(Buffer.from(await resposta.arrayBuffer()));
}

async function servirEstatico(caminho, saida) {
  const achado = RE_ESTATICO.exec(caminho === '/' ? '/index.html' : caminho);
  const cabecalhos = (tipo) => ({ 'content-type': tipo, 'cache-control': 'no-store' });
  if (achado) {
    try {
      const conteudo = await readFile(join(RAIZ, achado[1]));
      saida.writeHead(200, cabecalhos(TIPOS[achado[2]]));
      saida.end(conteudo);
      return;
    } catch {
      // não existe: cai no 404
    }
  }
  const pagina404 = await readFile(join(RAIZ, '404.html')).catch(() => 'Página não encontrada');
  saida.writeHead(404, cabecalhos(TIPOS.html));
  saida.end(pagina404);
}

export function criarServidorDev({ env = ENV_FALSO, agora = () => new Date(), log = console } = {}) {
  const rede = criarRedeFalsa({ env, agora });
  const dependencias = { env, fetch: rede.fetch, agora, log };
  const rotas = new Map([
    ['/api/pre-checkin', criarPreCheckin(dependencias)],
    ['/api/cadastros', criarCadastros(dependencias)],
    ['/api/links-do-portao', criarLinks(dependencias)],
  ]);

  const servidor = createServer(async (pedido, saida) => {
    try {
      const url = new URL(pedido.url, `http://${pedido.headers.host ?? ENDERECO}`);
      const handler = rotas.get(url.pathname);
      if (handler) {
        const temCorpo = !['GET', 'HEAD'].includes(pedido.method);
        const corpo = temCorpo ? await lerCorpo(pedido) : undefined;
        if (corpo === null) {
          await enviarResposta(json({ success: false, error: 'pedido_grande_demais' }, 413), saida);
          return;
        }
        const requisicao = new Request(url, {
          method: pedido.method,
          headers: { 'content-type': pedido.headers['content-type'] ?? 'application/json' },
          ...(temCorpo ? { body: corpo } : {}),
        });
        await enviarResposta(await handler(requisicao), saida);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        await enviarResposta(json({ success: false, error: 'nao_existe_no_dev_local' }, 404), saida);
        return;
      }
      if (pedido.method !== 'GET' && pedido.method !== 'HEAD') {
        saida.writeHead(405, { allow: 'GET' });
        saida.end();
        return;
      }
      let caminho;
      try {
        caminho = decodeURIComponent(url.pathname);
      } catch {
        caminho = '/%';
      }
      await servirEstatico(caminho, saida);
    } catch (erro) {
      log.error(`dev: erro ao atender (${erro?.name ?? 'Error'}: ${erro?.message ?? ''})`);
      if (!saida.headersSent) saida.writeHead(500);
      saida.end();
    }
  });
  return { servidor, rede };
}

function lerPorta(texto) {
  if (texto === undefined) return PORTA_PADRAO;
  const porta = Number(texto);
  if (!Number.isInteger(porta) || porta < 1 || porta > 65535) {
    throw new Error(`Porta inválida: "${texto}". Uso: node scripts/dev.mjs [porta]`);
  }
  return porta;
}

function iniciar() {
  let porta;
  try {
    porta = lerPorta(process.argv[2]);
  } catch (erro) {
    process.stderr.write(`${erro.message}\n`);
    process.exit(1);
  }
  const { servidor } = criarServidorDev();
  servidor.on('error', (erro) => {
    process.stderr.write(`Não consegui abrir a porta ${porta} (${erro.code ?? erro.name}).\n`);
    process.exit(1);
  });
  servidor.listen(porta, ENDERECO, () => {
    const origem = `http://${ENDERECO}:${porta}`;
    const [primeira] = reservasFalsas();
    const token = criarToken(
      {
        entrada: instanteEmSaoPaulo(primeira.entrada, '14:00'),
        saida: instanteEmSaoPaulo(primeira.saida, '11:00'),
      },
      segredoCadastro(ENV_FALSO.GATE_LINK_SECRET),
    );
    process.stdout.write(
      [
        '',
        'Cantinho da Dê — servidor local SIMULADO (nada aqui é real; os dados somem ao fechar)',
        '',
        `Pré-check-in da reserva falsa de ${primeira.entrada} a ${primeira.saida}:`,
        `  ${origem}/cadastro.html#reserva=${token}`,
        '',
        'Página do anfitrião:',
        `  ${origem}/links.html`,
        `  senha de teste: ${ENV_FALSO.GATE_ADMIN_SECRET}`,
        '',
        'Ctrl+C para encerrar.',
        '',
      ].join('\n'),
    );
  });
}

const executadoDireto = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDireto) iniciar();
