// POST /api/cadastros  —  página privada do anfitrião (links.html), mesma senha dos links
//   { senha, acao: "listar" }             → cadastros das reservas com saída de 2 dias atrás em diante
//                                           e os celulares com Face ID ativado (aparelhos)
//   { senha, acao: "base" }               → base de hóspedes: uma linha por CPF, com o histórico
//                                           de estadias (até 200 reservas, ver lib/supabase.mjs)
//   { senha, acao: "apagar", reservaId }  → apaga a reserva e as pessoas (pedido de exclusão, LGPD)
//   { senha, acao: "remover-aparelho", aparelhoId }       → a pessoa pode ativar outro celular
//   { senha, acao: "link-ativacao", reservaId, nome }     → código de uso único para ativar o
//                                           Face ID de quem não tem cadastro (família)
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
import { TAMANHO_MAXIMO_ROTULO, criarAtivacao } from './lib/webauthn.mjs';
import { montarBase } from './lib/base.mjs';
import { SupabaseErro, criarClienteSupabase, problemaDoSupabase } from './lib/supabase.mjs';

export const config = { path: '/api/cadastros' };

export const TAMANHO_MAXIMO_CORPO = 1024; // bytes

/** Reserva que saiu há mais de 2 dias some da lista (continua no banco até ser apagada). */
export const DIAS_APOS_A_SAIDA = 2;

const DIA_MS = 24 * 60 * 60 * 1000;
const TAMANHO_MINIMO_SENHA = 16;
const ACOES = new Set(['listar', 'base', 'apagar', 'remover-aparelho', 'link-ativacao']);
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const limparNome = (texto) =>
  typeof texto === 'string' ? texto.replace(/\s+/g, ' ').trim().slice(0, TAMANHO_MAXIMO_ROTULO) : '';

// Devolve true se o pedido da ação está completo e bem formado.
function pedidoValido(corpo) {
  if (corpo.acao === 'apagar') return reservaIdValido(corpo.reservaId);
  if (corpo.acao === 'remover-aparelho') return typeof corpo.aparelhoId === 'string' && RE_UUID.test(corpo.aparelhoId);
  if (corpo.acao === 'link-ativacao') return reservaIdValido(corpo.reservaId) && limparNome(corpo.nome).length >= 2;
  return true;
}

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
    if (!pedidoValido(corpo)) return falha(400, 'pedido_malformado');

    // Não usa o banco: o código é assinado, e o "uso único" é conferido ao ativar.
    if (corpo.acao === 'link-ativacao') {
      if (!env.GATE_LINK_SECRET) {
        log.error('cadastros: configuração ausente: GATE_LINK_SECRET');
        return falha(500, 'configuracao_ausente');
      }
      const ativacao = criarAtivacao({
        reservaId: corpo.reservaId,
        rotulo: limparNome(corpo.nome),
        agora: instante,
        segredo: env.GATE_LINK_SECRET,
      });
      log.info(`cadastros: link de ativação gerado para a reserva ${corpo.reservaId} em ${emBrasilia(instante)}`);
      return responder(200, { success: true, ativacao });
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

      if (corpo.acao === 'remover-aparelho') {
        await banco.removerPasskey(corpo.aparelhoId);
        log.info(`cadastros: aparelho removido em ${emBrasilia(instante)}`);
        return responder(200, { success: true });
      }

      // Base de hóspedes: todas as reservas com cadastro, agrupadas por CPF.
      if (corpo.acao === 'base') {
        const hospedes = montarBase(await banco.listar({ saidaDesde: new Date(0) }), instante);
        log.info(`cadastros: base consultada em ${emBrasilia(instante)}; ${hospedes.length} pessoas`);
        return responder(200, { success: true, hospedes });
      }

      const saidaDesde = new Date(instante.getTime() - DIAS_APOS_A_SAIDA * DIA_MS);
      const reservas = await banco.listar({ saidaDesde });
      const aparelhos = await banco.listarPasskeys();
      log.info(
        `cadastros: consulta em ${emBrasilia(instante)}; ${reservas.length} reservas com cadastro, ` +
          `${aparelhos.length} celulares ativados`,
      );
      return responder(200, { success: true, reservas, aparelhos });
    } catch (erro) {
      const detalhe = erro instanceof SupabaseErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
      log.error(`cadastros: falha no cadastro ao ${corpo.acao} (${detalhe})`);
      return falha(502, 'falha_no_cadastro');
    }
  };
}

export default criarHandler();
