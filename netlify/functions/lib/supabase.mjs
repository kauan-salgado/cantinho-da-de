// Cliente REST mínimo do Supabase (PostgREST), sem dependência: só fetch.
// Documentação: https://supabase.com/docs/guides/api  e  https://postgrest.org/en/stable/references/api.html
//
// A chave usada é a SERVICE ROLE: passa por cima do RLS e só pode existir no servidor.
// Ela nunca entra em mensagem de erro nem em log: SupabaseErro carrega só o tipo da falha,
// o status HTTP e, quando houver, o código curto do PostgREST/Postgres (ex.: "42501").
// O texto do erro do banco NÃO é repassado, porque pode trazer dado de hóspede.

import { reservaIdValido } from './cadastro.mjs';
import { lerAjuste } from './ajustes.mjs';

export const TIMEOUT_SUPABASE_MS = 8000;
export const MAXIMO_RESERVAS_LISTADAS = 200;

const FUNCAO_REGISTRAR = 'rpc/registrar_pre_checkin';
const RE_CODIGO = /^[A-Z0-9]{5,8}$/;
const RE_CREDENCIAL = /^[A-Za-z0-9_-]{16,1400}$/;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SupabaseErro extends Error {
  /** @param {'configuracao'|'rede'|'http'|'resposta'|'pedido'} tipo */
  constructor(tipo, mensagem, { status = null, codigo = null } = {}) {
    super(mensagem);
    this.name = 'SupabaseErro';
    this.tipo = tipo;
    this.status = status;
    this.codigo = codigo;
  }

  /** O banco recusou por já existir uma linha igual (unique). */
  get duplicado() {
    return this.status === 409 || this.codigo === '23505';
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
      throw new SupabaseErro('http', `HTTP ${resposta.status}${codigo ? ` (${codigo})` : ''}`, {
        status: resposta.status,
        codigo,
      });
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

    // ── Ajustes por reserva (tabela ajustes_reserva) ─────────────────────────────────

    /** O ajuste desta reserva (campos nulos = padrão). Sem linha no banco: tudo nulo. */
    async buscarAjuste(id) {
      exigirId(id);
      const consulta = new URLSearchParams({
        select: 'checkin,checkout,limite_pessoas',
        reserva_id: `eq.${id}`,
        limit: '1',
      });
      const [linha] = await lerLista(await chamar('GET', `ajustes_reserva?${consulta}`));
      return lerAjuste(linha ?? null);
    },

    /** Grava (ou substitui) o ajuste da reserva. */
    async gravarAjuste(id, ajuste, instante) {
      exigirId(id);
      await chamar('POST', 'ajustes_reserva?on_conflict=reserva_id', {
        prefer: 'resolution=merge-duplicates,return=minimal',
        corpo: {
          reserva_id: id,
          checkin: ajuste.checkin,
          checkout: ajuste.checkout,
          limite_pessoas: ajuste.limitePessoas,
          atualizado_em: instante.toISOString(),
        },
      });
    },

    /** Todos os ajustes, para o painel do anfitrião. */
    async listarAjustes() {
      const consulta = new URLSearchParams({ select: 'reserva_id,checkin,checkout,limite_pessoas', limit: '500' });
      const lista = await lerLista(await chamar('GET', `ajustes_reserva?${consulta}`));
      return lista
        .filter((a) => reservaIdValido(a?.reserva_id))
        .map((a) => ({ reservaId: a.reserva_id, ...lerAjuste(a) }));
    },

    /** Leva o período ajustado ao cadastro já enviado (a lista da portaria mostra o horário certo). */
    async atualizarPeriodoDaReserva(id, { entrada, saida }) {
      exigirId(id);
      const consulta = new URLSearchParams({ id: `eq.${id}` });
      await chamar('PATCH', `reservas?${consulta}`, {
        prefer: 'return=minimal',
        corpo: { entrada: entrada.toISOString(), saida: saida.toISOString() },
      });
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

    /**
     * Apaga a reserva; as pessoas vão junto (on delete cascade), e também os celulares
     * ativados com CPF. Os ativados por link do anfitrião (família) ficam: não são cadastro.
     * Não reclama se já não existia.
     */
    async apagar(id) {
      exigirId(id);
      const aparelhos = new URLSearchParams({ reserva_id: `eq.${id}`, cpf: 'not.is.null' });
      await chamar('DELETE', `passkeys?${aparelhos}`, { prefer: 'return=minimal' });
      const consulta = new URLSearchParams({ id: `eq.${id}` });
      await chamar('DELETE', `reservas?${consulta}`, { prefer: 'return=minimal' });
    },

    // ── Face ID do portão (tabela passkeys) ──────────────────────────────────────────

    /**
     * O que a tela do portão precisa, SEM nomes: quantas pessoas estão na lista, quantas
     * já ativaram o celular e os identificadores das credenciais da reserva.
     */
    async situacaoDoFaceId(id) {
      exigirId(id);
      const pessoasQ = new URLSearchParams({ select: 'cpf', reserva_id: `eq.${id}` });
      const chavesQ = new URLSearchParams({ select: 'credencial_id,cpf', reserva_id: `eq.${id}` });
      const [pessoas, chaves] = await Promise.all([
        chamar('GET', `hospedes?${pessoasQ}`).then(lerLista),
        chamar('GET', `passkeys?${chavesQ}`).then(lerLista),
      ]);
      const comCelular = new Set(chaves.map((k) => k?.cpf).filter(Boolean));
      const cpfs = pessoas.map((p) => p?.cpf).filter((cpf) => typeof cpf === 'string');
      return {
        cadastrados: cpfs.length,
        ativados: cpfs.filter((cpf) => comCelular.has(cpf)).length,
        credenciais: chaves.map((k) => k?.credencial_id).filter((c) => RE_CREDENCIAL.test(c ?? '')),
      };
    },

    /**
     * A pessoa da lista DESTA reserva com este CPF, e se ela já tem celular ativado.
     * null se o CPF não está na reserva.
     */
    async buscarHospedePorCpf(id, cpf) {
      exigirId(id);
      if (typeof cpf !== 'string' || !/^\d{11}$/.test(cpf)) throw new SupabaseErro('pedido', 'CPF inválido');
      const pessoaQ = new URLSearchParams({ select: 'nome,cpf', reserva_id: `eq.${id}`, cpf: `eq.${cpf}`, limit: '1' });
      const chaveQ = new URLSearchParams({ select: 'id', reserva_id: `eq.${id}`, cpf: `eq.${cpf}`, limit: '1' });
      const [[pessoa], chaves] = await Promise.all([
        chamar('GET', `hospedes?${pessoaQ}`).then(lerLista),
        chamar('GET', `passkeys?${chaveQ}`).then(lerLista),
      ]);
      if (pessoa?.cpf !== cpf) return null;
      return { nome: typeof pessoa.nome === 'string' ? pessoa.nome : '', cpf, ativado: chaves.length > 0 };
    },

    /**
     * Grava o celular ativado. Lança SupabaseErro com `duplicado` verdadeiro se a pessoa
     * já tem celular, se o link de ativação já foi usado ou se a credencial já existe.
     */
    async gravarPasskey({ reservaId, cpf = null, ativacao = null, rotulo, credencialId, chavePublica, algoritmo }) {
      exigirId(reservaId);
      await chamar('POST', 'passkeys', {
        prefer: 'return=minimal',
        corpo: {
          reserva_id: reservaId,
          cpf,
          ativacao,
          rotulo: String(rotulo ?? '').slice(0, 80),
          credencial_id: credencialId,
          chave_publica: chavePublica,
          algoritmo,
        },
      });
    },

    /** Queima o convite. Lança SupabaseErro `duplicado` se ele já foi usado alguma vez. */
    async queimarAtivacao(codigo) {
      if (typeof codigo !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(codigo)) {
        throw new SupabaseErro('pedido', 'código de ativação inválido');
      }
      await chamar('POST', 'ativacoes_usadas', { prefer: 'return=minimal', corpo: { codigo } });
    },

    /** Quantos CPFs errados esta reserva teve desde `desde` (conta no máximo `teto`). */
    async contarTentativas(id, desde, teto) {
      exigirId(id);
      const consulta = new URLSearchParams({
        select: 'id',
        reserva_id: `eq.${id}`,
        em: `gte.${desde.toISOString()}`,
        limit: String(teto),
      });
      return (await lerLista(await chamar('GET', `passkey_tentativas?${consulta}`))).length;
    },

    async anotarTentativa(id) {
      exigirId(id);
      await chamar('POST', 'passkey_tentativas', { prefer: 'return=minimal', corpo: { reserva_id: id } });
    },

    /** Chave pública de uma credencial DESTA reserva; null se não existe. */
    async buscarPasskey(id, credencialId) {
      exigirId(id);
      if (typeof credencialId !== 'string' || !RE_CREDENCIAL.test(credencialId)) return null;
      const consulta = new URLSearchParams({
        select: 'chave_publica,algoritmo,rotulo',
        reserva_id: `eq.${id}`,
        credencial_id: `eq.${credencialId}`,
        limit: '1',
      });
      const [linha] = await lerLista(await chamar('GET', `passkeys?${consulta}`));
      if (typeof linha?.chave_publica !== 'string') return null;
      return { chavePublica: linha.chave_publica, algoritmo: linha.algoritmo, rotulo: linha.rotulo ?? '' };
    },

    /** Anota o último uso (para o anfitrião ver quem abriu). */
    async marcarUsoDaPasskey(credencialId, instante) {
      if (typeof credencialId !== 'string' || !RE_CREDENCIAL.test(credencialId)) return;
      const consulta = new URLSearchParams({ credencial_id: `eq.${credencialId}` });
      await chamar('PATCH', `passkeys?${consulta}`, {
        prefer: 'return=minimal',
        corpo: { ultimo_uso: instante.toISOString() },
      });
    },

    /** Celulares ativados, para o painel do anfitrião. Sem a chave e sem o CPF. */
    async listarPasskeys() {
      const consulta = new URLSearchParams({
        select: 'id,reserva_id,rotulo,cpf,criado_em,ultimo_uso',
        order: 'criado_em.asc',
        limit: '500',
      });
      const lista = await lerLista(await chamar('GET', `passkeys?${consulta}`));
      return lista
        .filter((k) => reservaIdValido(k?.reserva_id) && RE_UUID.test(k?.id ?? ''))
        .map((k) => ({
          id: k.id,
          reservaId: k.reserva_id,
          nome: k.rotulo ?? '',
          tipo: k.cpf ? 'hospede' : 'convidado',
          ativadoEm: instanteIso(k.criado_em),
          ultimoUso: k.ultimo_uso ? instanteIso(k.ultimo_uso) : null,
        }));
    },

    /** Remove um celular: a pessoa pode ativar outro. Não reclama se já não existia. */
    async removerPasskey(id) {
      if (typeof id !== 'string' || !RE_UUID.test(id)) {
        throw new SupabaseErro('pedido', 'identificador de aparelho inválido');
      }
      const consulta = new URLSearchParams({ id: `eq.${id}` });
      await chamar('DELETE', `passkeys?${consulta}`, { prefer: 'return=minimal' });
    },
  };
}
