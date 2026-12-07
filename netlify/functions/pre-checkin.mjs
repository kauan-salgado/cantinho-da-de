// POST /api/pre-checkin  —  página do hóspede (cadastro.html)
//   { token, acao: "ver" }     → período da reserva e os NOMES já cadastrados (nada além de nomes)
//   { token, acao: "enviar", responsavel, hospedes, chegada, placa, ocasiao, aceitaOfertas,
//     aceitaTermos }           → grava; reenviar substitui o cadastro inteiro da reserva
//
// O token é o do link do cadastro (segredo derivado, ver lib/cadastro.mjs): o link do
// portão não é aceito aqui, e o daqui não abre o portão. Vale desde já até o check-out.
//
// Ordem: método → GATE_LINK_SECRET → corpo → token → ação → Supabase configurado →
// validação → Supabase. Token inválido nunca chega ao banco.
// Log: só instante, reserva (datas) e quantidade. Nunca nome, CPF, contato nem a chave.
//
// ATENÇÃO (limite por IP): o plano gratuito do Netlify aceita 2 regras de rate limit em
// código por projeto, e as duas já estão em abrir-portao e links-do-portao. Esta é a 3ª;
// conferir no log do deploy (etapa de pós-processamento) se foi aceita.
//   https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/

import { validarToken } from './lib/token.mjs';
import { STATUS_POR_MOTIVO, emBrasilia, falha, lerObjetoJson, responder } from './lib/http.mjs';
import {
  VALIDADE_ANTES_MS,
  montarRegistro,
  reservaId,
  segredoCadastro,
  validarCadastro,
} from './lib/cadastro.mjs';
import { SupabaseErro, criarClienteSupabase, problemaDoSupabase } from './lib/supabase.mjs';

export const config = {
  path: '/api/pre-checkin',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

/** Seis pessoas com nome, CPF e contato cabem com folga. */
export const TAMANHO_MAXIMO_CORPO = 8 * 1024; // bytes

const ACOES = new Set(['ver', 'enviar']);

export function criarHandler({
  env = process.env,
  fetch,
  agora = () => new Date(),
  log = console,
} = {}) {
  return async function preCheckin(req) {
    if (req.method !== 'POST') return falha(405, 'metodo_nao_permitido', { allow: 'POST' });

    if (!env.GATE_LINK_SECRET) {
      log.error('pre-checkin: configuração ausente: GATE_LINK_SECRET');
      return falha(500, 'configuracao_ausente');
    }

    const corpo = await lerObjetoJson(req, TAMANHO_MAXIMO_CORPO);
    if (corpo === null || typeof corpo.token !== 'string') return falha(400, 'token_malformado');

    const instante = agora();
    const validacao = validarToken(corpo.token, segredoCadastro(env.GATE_LINK_SECRET), instante, {
      margemAntesMs: VALIDADE_ANTES_MS,
    });
    if (!validacao.ok) {
      const [status, codigo] = STATUS_POR_MOTIVO[validacao.motivo] ?? [400, 'token_malformado'];
      return falha(status, codigo);
    }
    const periodo = { entrada: validacao.entrada, saida: validacao.saida };

    if (!ACOES.has(corpo.acao)) return falha(400, 'acao_invalida');

    const problema = problemaDoSupabase(env);
    if (problema) {
      log.error(`pre-checkin: cadastro indisponível: ${problema}`);
      return falha(503, 'cadastro_indisponivel');
    }

    let dados;
    if (corpo.acao === 'enviar') {
      const conferido = validarCadastro(corpo);
      if (!conferido.ok) {
        return responder(422, { success: false, error: 'dados_invalidos', campo: conferido.campo });
      }
      dados = conferido.dados;
    }

    const id = reservaId(periodo);
    try {
      const banco = criarClienteSupabase({
        url: env.SUPABASE_URL,
        chave: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch: fetch ?? globalThis.fetch,
      });

      if (corpo.acao === 'ver') {
        const { enviado, nomes } = await banco.buscarNomes(id);
        return responder(200, {
          success: true,
          reserva: { entrada: periodo.entrada.toISOString(), saida: periodo.saida.toISOString() },
          enviado,
          nomes,
        });
      }

      const registro = montarRegistro(dados, periodo, instante);
      await banco.registrar(registro);
      log.info(
        `pre-checkin: cadastro recebido em ${emBrasilia(instante)}; reserva de ` +
          `${emBrasilia(periodo.entrada)} a ${emBrasilia(periodo.saida)} (horário de Brasília); ` +
          `${registro.hospedes.length} pessoas`,
      );
      return responder(200, { success: true, total: registro.hospedes.length });
    } catch (erro) {
      // SupabaseErro já vem sem segredo e sem dado de hóspede; outros erros: só o nome.
      const detalhe = erro instanceof SupabaseErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
      log.error(`pre-checkin: falha no cadastro ao ${corpo.acao} (${detalhe})`);
      return falha(502, 'falha_no_cadastro');
    }
  };
}

export default criarHandler();
