// POST /api/pre-checkin  —  página do hóspede (cadastro.html)
//   { token, acao: "ver" }     → período da reserva e os NOMES já cadastrados (nada além de nomes)
//   { token, acao: "enviar", responsavel, hospedes, chegada, placa, ocasiao, aceitaOfertas,
//     aceitaTermos }           → grava; reenviar substitui o cadastro inteiro da reserva
//
// O token é o do link do cadastro (segredo derivado, ver lib/cadastro.mjs): o link do
// portão não é aceito aqui, e o daqui não abre o portão. Vale desde já até o check-out.
// Com o cadastro ENVIADO, a resposta traz `guia`: o caminho do guia já com o controle do
// portão desta reserva, para o hóspede receber um link só. Antes do cadastro, não vai.
// (O portão continua pedindo o Face ID de um CPF cadastrado, dentro do período.)
// Horários e limite de pessoas podem ter sido ajustados pelo anfitrião (lib/ajustes.mjs):
// o que vale é o que está no banco para esta reserva.
//
// Ordem: método → GATE_LINK_SECRET → corpo → token → ação → Supabase configurado →
// ajuste da reserva → validação → Supabase. Token inválido nunca chega ao banco.
// Log: só instante, reserva (datas) e quantidade. Nunca nome, CPF, contato nem a chave.
//
// ATENÇÃO (limite por IP): o plano gratuito do Netlify aceita 2 regras de rate limit em
// código por projeto, e as duas já estão em abrir-portao e links-do-portao. Esta é a 3ª;
// conferir no log do deploy (etapa de pós-processamento) se foi aceita.
//   https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/

import { criarToken, validarToken } from './lib/token.mjs';
import { STATUS_POR_MOTIVO, emBrasilia, falha, lerObjetoJson, responder } from './lib/http.mjs';
import {
  VALIDADE_ANTES_MS,
  montarRegistro,
  reservaId,
  segredoCadastro,
  validarCadastro,
} from './lib/cadastro.mjs';
import { SupabaseErro, criarClienteSupabase, problemaDoSupabase } from './lib/supabase.mjs';
import {
  FOLGA_DO_AJUSTE_MS,
  LIMITE_MAXIMO,
  foraDoPeriodo,
  limiteDePessoas,
  periodoEfetivo,
} from './lib/ajustes.mjs';

export const config = {
  path: '/api/pre-checkin',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

/** Trinta pessoas (o teto do ajuste) com nome e CPF cabem com folga. */
export const TAMANHO_MAXIMO_CORPO = 16 * 1024; // bytes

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
      margemDepoisMs: FOLGA_DO_AJUSTE_MS,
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

    // Dado inválido não chega ao banco. O limite de pessoas DESTA reserva só se conhece
    // depois de consultar o ajuste; aqui vale o teto, e a conta certa vem logo abaixo.
    let dados;
    if (corpo.acao === 'enviar') {
      const conferido = validarCadastro(corpo, { maximoPessoas: LIMITE_MAXIMO });
      if (!conferido.ok) {
        return responder(422, { success: false, error: 'dados_invalidos', campo: conferido.campo });
      }
      dados = conferido.dados;
    }

    const id = reservaId(periodo);
    const guia = `/#portao=${criarToken(periodo, env.GATE_LINK_SECRET)}`;
    try {
      const banco = criarClienteSupabase({
        url: env.SUPABASE_URL,
        chave: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch: fetch ?? globalThis.fetch,
      });

      const ajuste = await banco.buscarAjuste(id);
      const efetivo = periodoEfetivo(periodo, ajuste);
      const motivo = foraDoPeriodo(efetivo, instante, { antesMs: VALIDADE_ANTES_MS });
      if (motivo) return falha(...STATUS_POR_MOTIVO[motivo]);
      const limitePessoas = limiteDePessoas(ajuste);

      if (corpo.acao === 'ver') {
        const { enviado, nomes } = await banco.buscarNomes(id);
        return responder(200, {
          success: true,
          reserva: { entrada: efetivo.entrada.toISOString(), saida: efetivo.saida.toISOString() },
          limitePessoas,
          enviado,
          nomes,
          ...(enviado ? { guia } : {}),
        });
      }

      if (dados.hospedes.length + 1 > limitePessoas) {
        return responder(422, { success: false, error: 'dados_invalidos', campo: 'hospedes', limitePessoas });
      }

      // O id continua sendo o do link; as datas gravadas são as que valem de verdade.
      const registro = {
        ...montarRegistro(dados, periodo, instante),
        entrada: efetivo.entrada.toISOString(),
        saida: efetivo.saida.toISOString(),
      };
      await banco.registrar(registro);
      log.info(
        `pre-checkin: cadastro recebido em ${emBrasilia(instante)}; reserva de ` +
          `${emBrasilia(efetivo.entrada)} a ${emBrasilia(efetivo.saida)} (horário de Brasília); ` +
          `${registro.hospedes.length} pessoas`,
      );
      return responder(200, { success: true, total: registro.hospedes.length, guia });
    } catch (erro) {
      // SupabaseErro já vem sem segredo e sem dado de hóspede; outros erros: só o nome.
      const detalhe = erro instanceof SupabaseErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
      log.error(`pre-checkin: falha no cadastro ao ${corpo.acao} (${detalhe})`);
      return falha(502, 'falha_no_cadastro');
    }
  };
}

export default criarHandler();
