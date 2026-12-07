// POST /api/abrir-portao  —  corpo {"token": "<token da reserva>", "desafio": "...",
//                                    "passkey": { id, clientDataJSON, authenticatorData, signature }}
// O link sozinho NÃO abre mais: é preciso a assinatura de um celular ativado nesta reserva,
// feita depois do Face ID / biometria (ver /api/passkey e lib/webauthn.mjs). Vale para todo
// link, inclusive os de família e de bloqueio manual (decisão do Kauan em 2026-12-07).
// Formato Netlify Functions atual (ESM): export default async (req, context) => Response.
//
// Rota e limite por IP vêm do `config` exportado abaixo. O rate limit do Netlify exige
// `path`, e com `path` a URL padrão /.netlify/functions/abrir-portao deixa de existir
// (decisão do Maestro em 2026-11-15: endpoint passa a ser /api/abrir-portao). Acima de
// 5 chamadas por minuto por IP, a borda do Netlify bloqueia com HTTP 429 antes de a
// função rodar; o corpo dessa resposta não é o nosso JSON.
//   https://docs.netlify.com/build/functions/get-started/
//   https://docs.netlify.com/build/functions/configuration/  (path; limite síncrono de 60 s)
//   https://docs.netlify.com/build/functions/environment-variables/  (process.env)
//   https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
//
// Ordem: método → configuração → corpo → token → biometria → Tuya. Token inválido ou
// biometria que não confere nunca chegam à Tuya. Sem banco configurado, o portão NÃO abre
// pelo link (falha fechada): resta o controle físico.
// Janela de uso: exatamente do check-in ao check-out, sem folga (MARGEM_*_MS = 0,
// aplicadas aqui no servidor; o token guarda só as datas reais, que são as que vão ao log).
// Na Tuya: switch_1 true → 1 s → switch_1 false (desligamento de segurança, ver lib/tuya.mjs).

import { validarToken } from './lib/token.mjs';
import { criarClienteTuya, TuyaErro } from './lib/tuya.mjs';
import { reservaId } from './lib/cadastro.mjs';
import { SupabaseErro, criarClienteSupabase, problemaDoSupabase } from './lib/supabase.mjs';
import { desafioValido, verificarAssinatura } from './lib/webauthn.mjs';
import {
  STATUS_POR_MOTIVO,
  emBrasilia,
  falha,
  lerObjetoJson,
  responder,
} from './lib/http.mjs';

/** Token (~110) + desafio (~140) + a resposta do celular (~1 KB em base64url). */
export const TAMANHO_MAXIMO_CORPO = 4096;

export const config = {
  path: '/api/abrir-portao',
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

/** O link vale a partir do horário exato do check-in... */
export const MARGEM_ANTES_MS = 0;
/** ...até o horário exato do check-out. */
export const MARGEM_DEPOIS_MS = 0;

const VARIAVEIS = ['TUYA_ACCESS_ID', 'TUYA_ACCESS_SECRET', 'TUYA_DEVICE_ID', 'GATE_LINK_SECRET'];

// Confere a biometria. Devolve null se confere, ou a resposta de erro a devolver.
async function conferirBiometria({ corpo, id, origem, instante, env, fetch, log }) {
  const problema = problemaDoSupabase(env);
  if (problema) {
    log.error(`abrir-portao: banco da biometria indisponível: ${problema}`);
    return falha(503, 'biometria_indisponivel');
  }
  const resposta = corpo.passkey;
  if (resposta === null || typeof resposta !== 'object' || typeof resposta.id !== 'string') {
    return falha(401, 'biometria_necessaria');
  }
  if (!desafioValido(corpo.desafio, { reservaId: id, agora: instante, segredo: env.GATE_LINK_SECRET })) {
    return falha(401, 'desafio_invalido');
  }

  let banco;
  let chave;
  try {
    banco = criarClienteSupabase({
      url: env.SUPABASE_URL,
      chave: env.SUPABASE_SERVICE_ROLE_KEY,
      fetch: fetch ?? globalThis.fetch,
    });
    chave = await banco.buscarPasskey(id, resposta.id);
  } catch (erro) {
    const detalhe = erro instanceof SupabaseErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
    log.error(`abrir-portao: falha ao buscar a biometria (${detalhe})`);
    return falha(502, 'falha_na_biometria');
  }
  if (!chave) return falha(401, 'celular_nao_ativado');

  const conferencia = verificarAssinatura({
    resposta,
    desafio: corpo.desafio,
    origem,
    chavePublica: chave.chavePublica,
    algoritmo: chave.algoritmo,
  });
  if (!conferencia.ok) {
    log.warn(`abrir-portao: biometria recusada na reserva ${id} (${conferencia.motivo})`);
    return falha(401, 'biometria_invalida');
  }

  // Anotar o uso é cortesia para o anfitrião: se falhar, o portão abre do mesmo jeito.
  await banco.marcarUsoDaPasskey(resposta.id, instante).catch(() => {});
  return null;
}

export function criarHandler({
  env = process.env,
  fetch,
  agora = () => new Date(),
  log = console,
  esperar,
} = {}) {
  return async function abrirPortao(req) {
    if (req.method !== 'POST') {
      return falha(405, 'metodo_nao_permitido', { allow: 'POST' });
    }

    const faltando = VARIAVEIS.filter((nome) => !env[nome]);
    if (faltando.length > 0) {
      log.error(`abrir-portao: configuração ausente: ${faltando.join(', ')}`);
      return falha(500, 'configuracao_ausente');
    }

    const corpo = await lerObjetoJson(req, TAMANHO_MAXIMO_CORPO);
    const token = typeof corpo?.token === 'string' ? corpo.token : null;
    if (token === null) return falha(400, 'token_malformado');

    const instante = agora();
    const validacao = validarToken(token, env.GATE_LINK_SECRET, instante, {
      margemAntesMs: MARGEM_ANTES_MS,
      margemDepoisMs: MARGEM_DEPOIS_MS,
    });
    if (!validacao.ok) {
      const [status, codigo] = STATUS_POR_MOTIVO[validacao.motivo] ?? [400, 'token_malformado'];
      return falha(status, codigo);
    }

    const recusa = await conferirBiometria({
      corpo,
      id: reservaId(validacao),
      origem: new URL(req.url).origin,
      instante,
      env,
      fetch,
      log,
    });
    if (recusa) return recusa;

    let resultado;
    try {
      const cliente = criarClienteTuya({
        accessId: env.TUYA_ACCESS_ID,
        accessSecret: env.TUYA_ACCESS_SECRET,
        fetch,
        ...(esperar ? { esperar } : {}),
      });
      resultado = await cliente.abrirPortao(env.TUYA_DEVICE_ID);
    } catch (erro) {
      // TuyaErro já vem sem segredo; outros erros: só o nome.
      const detalhe = erro instanceof TuyaErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
      log.error(`abrir-portao: falha no portão (${detalhe})`);
      return falha(502, 'falha_no_portao');
    }

    // O true foi aceito: o portão abriu. Falha no false não muda a resposta ao hóspede.
    if (!resultado.desligado) {
      const e = resultado.erroDesligar;
      log.error(
        `abrir-portao: DESLIGAMENTO DE SEGURANÇA FALHOU após 2 tentativas; o relé pode ter ` +
          `ficado ligado, conferir no app (${e?.tipo}: ${e?.message})`,
      );
    }

    log.info(
      `portão aberto em ${emBrasilia(instante)}; reserva de ${emBrasilia(validacao.entrada)} ` +
        `a ${emBrasilia(validacao.saida)} (horário de Brasília)`,
    );
    return responder(200, { success: true });
  };
}

export default criarHandler();
