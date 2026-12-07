// POST /api/cadastros  —  página privada do anfitrião (links.html), mesma senha dos links
//   { senha, acao: "listar" }             → cadastros das reservas com saída de 2 dias atrás em diante
//   { senha, acao: "apagar", reservaId }  → apaga a reserva e as pessoas (pedido de exclusão, LGPD)
//
// Ordem: método → GATE_ADMIN_SECRET → corpo → senha → ação → Supabase configurado → Supabase.
// Senha errada nunca chega ao banco. Esta resposta é a única que devolve CPF e contato.
// Log: só instante e quantidade. Nunca a senha, a chave, nome ou CPF.
//
// Sem regra de rate limit em código aqui: o plano gratuito do Netlify aceita 2 por projeto
// (abrir-portao e links-do-portao). A defesa contra adivinhação é a senha longa
// (mínimo de 16 caracteres, exigido abaixo) e a comparação em tempo constante.

import { createHash, timingSafeEqual } from 'node:crypto';
import { emBrasilia, falha, lerObjetoJson, responder } from './lib/http.mjs';
import { reservaIdValido } from './lib/cadastro.mjs';
import { SupabaseErro, criarClienteSupabase, problemaDoSupabase } from './lib/supabase.mjs';

export const config = { path: '/api/cadastros' };

export const TAMANHO_MAXIMO_CORPO = 1024; // bytes

/** Reserva que saiu há mais de 2 dias some da lista (continua no banco até ser apagada). */
export const DIAS_APOS_A_SAIDA = 2;

const DIA_MS = 24 * 60 * 60 * 1000;
const TAMANHO_MINIMO_SENHA = 16;
const ACOES = new Set(['listar', 'apagar']);

// Igual a links-do-portao.mjs: compara os SHA-256 (tamanho fixo, tempo constante, sem
// vazar o tamanho da senha).
function senhaConfere(digitada, certa) {
  const a = createHash('sha256').update(digitada, 'utf8').digest();
  const b = createHash('sha256').update(certa, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export function criarHandler({
  env = process.env,
  fetch,
  agora = () => new Date(),
  log = console,
} = {}) {
  return async function cadastros(req) {
    if (req.method !== 'POST') return falha(405, 'metodo_nao_permitido', { allow: 'POST' });

    if (!env.GATE_ADMIN_SECRET || env.GATE_ADMIN_SECRET.length < TAMANHO_MINIMO_SENHA) {
      log.error(
        `cadastros: configuração ausente: GATE_ADMIN_SECRET (ausente ou com menos de ` +
          `${TAMANHO_MINIMO_SENHA} caracteres)`,
      );
      return falha(500, 'configuracao_ausente');
    }

    const corpo = await lerObjetoJson(req, TAMANHO_MAXIMO_CORPO);
    if (corpo === null || typeof corpo.senha !== 'string') return falha(400, 'pedido_malformado');

    const instante = agora();
    if (!senhaConfere(corpo.senha, env.GATE_ADMIN_SECRET)) {
      log.warn(`cadastros: senha errada em ${emBrasilia(instante)}`);
      return falha(401, 'senha_invalida');
    }

    if (!ACOES.has(corpo.acao)) return falha(400, 'acao_invalida');
    if (corpo.acao === 'apagar' && !reservaIdValido(corpo.reservaId)) {
      return falha(400, 'pedido_malformado');
    }

    const problema = problemaDoSupabase(env);
    if (problema) {
      log.error(`cadastros: cadastro indisponível: ${problema}`);
      return falha(503, 'cadastro_indisponivel');
    }

    try {
      const banco = criarClienteSupabase({
        url: env.SUPABASE_URL,
        chave: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch: fetch ?? globalThis.fetch,
      });

      if (corpo.acao === 'apagar') {
        await banco.apagar(corpo.reservaId);
        log.info(`cadastros: reserva ${corpo.reservaId} apagada em ${emBrasilia(instante)}`);
        return responder(200, { success: true });
      }

      const saidaDesde = new Date(instante.getTime() - DIAS_APOS_A_SAIDA * DIA_MS);
      const reservas = await banco.listar({ saidaDesde });
      log.info(`cadastros: consulta em ${emBrasilia(instante)}; ${reservas.length} reservas com cadastro`);
      return responder(200, { success: true, reservas });
    } catch (erro) {
      const detalhe = erro instanceof SupabaseErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
      log.error(`cadastros: falha no cadastro ao ${corpo.acao} (${detalhe})`);
      return falha(502, 'falha_no_cadastro');
    }
  };
}

export default criarHandler();
