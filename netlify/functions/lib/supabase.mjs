// Cliente REST mínimo do Supabase (PostgREST), sem dependência: só fetch.
// Documentação: https://supabase.com/docs/guides/api  e  https://postgrest.org/en/stable/references/api.html
//
// A chave usada é a SERVICE ROLE: passa por cima do RLS e só pode existir no servidor.
// Ela nunca entra em mensagem de erro nem em log: SupabaseErro carrega só o tipo da falha,
// o status HTTP e, quando houver, o código curto do PostgREST/Postgres (ex.: "42501").
// O texto do erro do banco NÃO é repassado, porque pode trazer dado de hóspede.

import { reservaIdValido } from './cadastro.mjs';

export const TIMEOUT_SUPABASE_MS = 8000;
export const MAXIMO_RESERVAS_LISTADAS = 200;

const FUNCAO_REGISTRAR = 'rpc/registrar_pre_checkin';
const RE_CODIGO = /^[A-Z0-9]{5,8}$/;

export class SupabaseErro extends Error {
  /** @param {'configuracao'|'rede'|'http'|'resposta'|'pedido'} tipo */
  constructor(tipo, mensagem) {
    super(mensagem);
    this.name = 'SupabaseErro';
    this.tipo = tipo;
  }
}

/** Devolve o motivo (sem valores) se SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY não servem, ou null. */
export function problemaDoSupabase(env) {
  for (const nome of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!env[nome]) return `${nome} ausente`;
  }
  let url;
  try {
    url = new URL(env.SUPABASE_URL);
  } catch {
    return 'SUPABASE_URL não é uma URL';
  }
  return url.protocol === 'https:' ? null : 'SUPABASE_URL não é https';
}

// Só o código curto do erro, quando existir e tiver cara de código.
async function codigoDoErro(resposta) {
  try {
    const corpo = await resposta.json();
    return typeof corpo?.code === 'string' && RE_CODIGO.test(corpo.code) ? corpo.code : null;
  } catch {
    return null;
  }
}

const instanteIso = (valor) => {
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data.toISOString();
};

export function criarClienteSupabase({ url, chave, fetch: fetchFn = globalThis.fetch } = {}) {
  if (typeof url !== 'string' || !url || typeof chave !== 'string' || !chave) {
    throw new SupabaseErro('configuracao', 'endereço ou chave do Supabase ausente');
  }
  const base = `${url.replace(/\/+$/, '')}/rest/v1/`;

  async function chamar(metodo, caminho, { corpo, prefer } = {}) {
    let resposta;
    try {
      resposta = await fetchFn(`${base}${caminho}`, {
        method: metodo,
        headers: {
          apikey: chave,
          authorization: `Bearer ${chave}`,
          accept: 'application/json',
          ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
          ...(prefer ? { prefer } : {}),
        },
        ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
        signal: AbortSignal.timeout(TIMEOUT_SUPABASE_MS),
      });
    } catch (erro) {
      // Só o tipo: a mensagem original pode trazer o endereço ou o corpo.
      throw new SupabaseErro('rede', `rede: ${erro?.name ?? 'Error'}`);
    }
    if (!resposta.ok) {
      const codigo = await codigoDoErro(resposta);
      throw new SupabaseErro('http', `HTTP ${resposta.status}${codigo ? ` (${codigo})` : ''}`);
    }
    return resposta;
  }

  async function lerLista(resposta) {
    let lista;
    try {
      lista = await resposta.json();
    } catch {
      throw new SupabaseErro('resposta', 'resposta não é JSON');
    }
    if (!Array.isArray(lista)) throw new SupabaseErro('resposta', 'resposta não é uma lista');
    return lista;
  }

  function exigirId(id) {
    if (!reservaIdValido(id)) throw new SupabaseErro('pedido', 'identificador de reserva inválido');
  }

  return {
    /** Grava (ou substitui) o cadastro inteiro da reserva numa transação só. */
    async registrar(registro) {
      exigirId(registro?.id);
      await chamar('POST', FUNCAO_REGISTRAR, { corpo: { p: registro } });
    },

    /** Só os nomes de quem já foi cadastrado: CPF e contato nem saem do banco. */
    async buscarNomes(id) {
      exigirId(id);
      const consulta = new URLSearchParams({
        select: 'id,hospedes(nome,responsavel,ordem)',
        id: `eq.${id}`,
      });
      const lista = await lerLista(await chamar('GET', `reservas?${consulta}`));
      const pessoas = Array.isArray(lista[0]?.hospedes) ? lista[0].hospedes : [];
      const nomes = [...pessoas]
        .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0))
        .map((p) => p?.nome)
        .filter((nome) => typeof nome === 'string');
      return { enviado: nomes.length > 0, nomes };
    },

    /** Reservas com saída a partir de `saidaDesde`, com as pessoas, para o painel do anfitrião. */
    async listar({ saidaDesde }) {
      const consulta = new URLSearchParams({
        select: '*,hospedes(*)',
        saida: `gte.${saidaDesde.toISOString()}`,
        order: 'entrada.asc',
        limit: String(MAXIMO_RESERVAS_LISTADAS),
      });
      const lista = await lerLista(await chamar('GET', `reservas?${consulta}`));
      return lista
        .filter((r) => reservaIdValido(r?.id))
        .map((r) => ({
          reservaId: r.id,
          entrada: instanteIso(r.entrada),
          saida: instanteIso(r.saida),
          chegada: r.chegada ?? '',
          placa: r.placa ?? '',
          ocasiao: r.ocasiao ?? '',
          enviadoEm: instanteIso(r.enviado_em),
          pessoas: (Array.isArray(r.hospedes) ? [...r.hospedes] : [])
            .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0))
            .map((p) => ({
              nome: p.nome,
              cpf: p.cpf,
              responsavel: p.responsavel === true,
              whatsapp: p.whatsapp ?? '',
              email: p.email ?? '',
              aceitaOfertas: p.aceita_ofertas === true,
            })),
        }));
    },

    /** Apaga a reserva; as pessoas vão junto (on delete cascade). Não reclama se já não existia. */
    async apagar(id) {
      exigirId(id);
      const consulta = new URLSearchParams({ id: `eq.${id}` });
      await chamar('DELETE', `reservas?${consulta}`, { prefer: 'return=minimal' });
    },
  };
}
