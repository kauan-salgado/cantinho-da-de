// POST /api/passkey  —  Face ID / biometria do portão (passkey, WebAuthn).
// Corpo: { "token": "<token do portão>", "acao": "opcoes" | "registrar", ... }
//
//   opcoes     → devolve o desafio a assinar, as credenciais já ativadas nesta reserva e a
//                lista de nomes (sem CPF) para a pessoa se identificar. Com "ativacao"
//                (link gerado pelo anfitrião), diz também se o convite ainda vale.
//   registrar  → ativa ESTE celular. Duas formas de provar quem é:
//                  a) hóspede: { ordem, cpf } iguais aos do pré-check-in; um celular por pessoa;
//                  b) convidado do anfitrião: { ativacao } de uso único (família).
//
// Abrir o portão continua em /api/abrir-portao, que agora exige a assinatura do celular.
// Aqui o token vale desde antes do check-in (para a pessoa chegar com o celular pronto)
// até o check-out; ativar não abre nada.
//
// Adivinhar CPF: quem segura é a trava POR RESERVA no banco (5 CPFs errados por hora travam
// a ativação por CPF daquela reserva; o convite do anfitrião continua valendo). O limite por
// IP abaixo é só um reforço: o plano gratuito do Netlify pode não aplicar esta regra.
// O celular é conferido ANTES do CPF, para a resposta não revelar se o CPF estava certo.
// Ordem: método → configuração → corpo → token → ação → banco.

import { validarToken } from './lib/token.mjs';
import { VALIDADE_ANTES_MS, cpfValido, reservaId } from './lib/cadastro.mjs';
import { SupabaseErro, criarClienteSupabase, problemaDoSupabase } from './lib/supabase.mjs';
import { STATUS_POR_MOTIVO, emBrasilia, falha, lerObjetoJson, responder } from './lib/http.mjs';
import { criarDesafio, desafioValido, lerAtivacao, verificarRegistro } from './lib/webauthn.mjs';

export const config = {
  path: '/api/passkey',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

export const TAMANHO_MAXIMO_CORPO = 4096;
const ACOES = new Set(['opcoes', 'registrar']);
const NOME_DO_SITE = 'Cantinho da Dê';
/** CPFs errados tolerados por reserva dentro da janela, antes de travar a ativação por CPF. */
export const MAXIMO_TENTATIVAS = 5;
export const JANELA_TENTATIVAS_MS = 60 * 60 * 1000;

const soDigitos = (texto) => (typeof texto === 'string' ? texto.replace(/\D/g, '') : '');

export function criarHandler({
  env = process.env,
  fetch,
  agora = () => new Date(),
  log = console,
} = {}) {
  return async function passkey(req) {
    if (req.method !== 'POST') return falha(405, 'metodo_nao_permitido', { allow: 'POST' });

    if (!env.GATE_LINK_SECRET) {
      log.error('passkey: configuração ausente: GATE_LINK_SECRET');
      return falha(500, 'configuracao_ausente');
    }

    const corpo = await lerObjetoJson(req, TAMANHO_MAXIMO_CORPO);
    if (corpo === null || typeof corpo.token !== 'string') return falha(400, 'token_malformado');

    const instante = agora();
    const segredo = env.GATE_LINK_SECRET;
    const validacao = validarToken(corpo.token, segredo, instante, {
      margemAntesMs: VALIDADE_ANTES_MS,
    });
    if (!validacao.ok) {
      const [status, codigo] = STATUS_POR_MOTIVO[validacao.motivo] ?? [400, 'token_malformado'];
      return falha(status, codigo);
    }
    if (!ACOES.has(corpo.acao)) return falha(400, 'acao_invalida');

    const problema = problemaDoSupabase(env);
    if (problema) {
      log.error(`passkey: banco indisponível: ${problema}`);
      return falha(503, 'biometria_indisponivel');
    }

    const id = reservaId(validacao);
    const origem = new URL(req.url).origin;
    const convite =
      typeof corpo.ativacao === 'string'
        ? lerAtivacao(corpo.ativacao, { reservaId: id, agora: instante, segredo })
        : null;

    try {
      const banco = criarClienteSupabase({
        url: env.SUPABASE_URL,
        chave: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch: fetch ?? globalThis.fetch,
      });

      if (corpo.acao === 'opcoes') {
        const situacao = await banco.situacaoDoFaceId(id);
        return responder(200, {
          success: true,
          desafio: criarDesafio({ reservaId: id, agora: instante, segredo }),
          rpId: new URL(origem).hostname,
          rpNome: NOME_DO_SITE,
          credenciais: situacao.credenciais,
          pessoas: situacao.pessoas,
          convite: typeof corpo.ativacao === 'string' ? { valido: convite !== null, nome: convite?.rotulo ?? '' } : null,
        });
      }

      // ── registrar ──
      if (!desafioValido(corpo.desafio, { reservaId: id, agora: instante, segredo })) {
        return falha(400, 'desafio_invalido');
      }

      if (typeof corpo.ativacao === 'string' && !convite) return falha(403, 'ativacao_invalida');

      const registro = verificarRegistro({ credencial: corpo.credencial, desafio: corpo.desafio, origem });
      if (!registro.ok) {
        log.warn(`passkey: registro recusado na reserva ${id} (${registro.motivo})`);
        return falha(400, 'biometria_invalida');
      }

      let dono;
      if (convite) {
        // Queima o convite antes de gravar: nem remover o celular depois o faz valer de novo.
        try {
          await banco.queimarAtivacao(convite.codigo);
        } catch (erro) {
          if (erro instanceof SupabaseErro && erro.duplicado) return falha(409, 'ja_ativado');
          throw erro;
        }
        dono = { ativacao: convite.codigo, rotulo: convite.rotulo };
      } else {
        const desde = new Date(instante.getTime() - JANELA_TENTATIVAS_MS);
        if ((await banco.contarTentativas(id, desde, MAXIMO_TENTATIVAS)) >= MAXIMO_TENTATIVAS) {
          log.warn(`passkey: ativação por CPF travada na reserva ${id} em ${emBrasilia(instante)}`);
          return falha(429, 'ativacao_bloqueada');
        }
        const cpf = soDigitos(corpo.cpf);
        const ordemValida = Number.isInteger(corpo.ordem) && corpo.ordem >= 1 && corpo.ordem <= 99;
        const pessoa = ordemValida && cpfValido(cpf) ? await banco.buscarHospede(id, corpo.ordem) : null;
        // Mesma resposta para "não existe" e "CPF errado": não revela quem está na lista.
        if (!pessoa || pessoa.cpf !== cpf) {
          await banco.anotarTentativa(id);
          log.warn(`passkey: CPF não confere na reserva ${id} em ${emBrasilia(instante)}`);
          return falha(403, 'cpf_nao_confere');
        }
        dono = { cpf, rotulo: pessoa.nome };
      }

      try {
        await banco.gravarPasskey({
          reservaId: id,
          credencialId: registro.credencialId,
          chavePublica: registro.chavePublica,
          algoritmo: registro.algoritmo,
          ...dono,
        });
      } catch (erro) {
        if (erro instanceof SupabaseErro && erro.duplicado) return falha(409, 'ja_ativado');
        throw erro;
      }

      log.info(
        `passkey: celular ativado na reserva ${id} em ${emBrasilia(instante)} ` +
          `(${dono.cpf ? 'hóspede' : 'convidado do anfitrião'})`,
      );
      return responder(200, { success: true, credencialId: registro.credencialId });
    } catch (erro) {
      const detalhe = erro instanceof SupabaseErro ? `${erro.tipo}: ${erro.message}` : erro?.name;
      log.error(`passkey: falha no banco ao ${corpo.acao} (${detalhe})`);
      return falha(502, 'falha_na_biometria');
    }
  };
}

export default criarHandler();
