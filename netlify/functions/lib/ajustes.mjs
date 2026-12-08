// Ajuste por reserva, feito pelo anfitrião no /links.html: horário de check-in, horário de
// check-out e limite de pessoas. O link (token) NÃO muda: ele continua carregando o período
// padrão do calendário, e as funções consultam o ajuste salvo no banco pelo id da reserva.
//
// Só o horário muda, nunca o dia: o check-in ajustado cai no mesmo dia da entrada e o
// check-out no mesmo dia da saída (relógio de Brasília). Por isso o período ajustado fica
// sempre a menos de 24 h do período do token — é a folga que as funções dão ao validar o
// token antes de consultar o banco (FOLGA_DO_AJUSTE_MS).

import { MAXIMO_PESSOAS, reservaIdValido } from './cadastro.mjs';
import { instanteEmSaoPaulo } from './token.mjs';

export const LIMITE_PADRAO = MAXIMO_PESSOAS;
/** Teto do limite por reserva: a capacidade do uso diurno. */
export const LIMITE_MAXIMO = 30;
export const FOLGA_DO_AJUSTE_MS = 24 * 60 * 60 * 1000;

const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const formatoDia = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const SEM_AJUSTE = Object.freeze({ checkin: null, checkout: null, limitePessoas: null });

const lerHora = (valor) => (typeof valor === 'string' && RE_HORA.test(valor) ? valor : null);
const lerLimite = (valor) =>
  Number.isInteger(valor) && valor >= 1 && valor <= LIMITE_MAXIMO ? valor : null;

/** Linha do banco → ajuste. Qualquer campo ausente ou inválido vira null (vale o padrão). */
export function lerAjuste(linha) {
  if (linha === null || typeof linha !== 'object') return SEM_AJUSTE;
  return {
    checkin: lerHora(linha.checkin),
    checkout: lerHora(linha.checkout),
    limitePessoas: lerLimite(linha.limite_pessoas ?? linha.limitePessoas),
  };
}

/** O período do token a partir do id "<entrada>-<saída>" (epoch em segundos). */
export function periodoDoId(id) {
  if (!reservaIdValido(id)) return null;
  const [entrada, saida] = id.split('-').map((s) => new Date(Number(s) * 1000));
  return saida > entrada ? { entrada, saida } : null;
}

/** Período que vale de verdade: o do token, com os horários do ajuste (se houver). */
export function periodoEfetivo({ entrada, saida }, ajuste = SEM_AJUSTE) {
  return {
    entrada: ajuste?.checkin ? instanteEmSaoPaulo(formatoDia.format(entrada), ajuste.checkin) : entrada,
    saida: ajuste?.checkout ? instanteEmSaoPaulo(formatoDia.format(saida), ajuste.checkout) : saida,
  };
}

export const limiteDePessoas = (ajuste) => ajuste?.limitePessoas ?? LIMITE_PADRAO;

/** entrada − antesMs <= agora <= saída. Devolve null se está dentro, ou o motivo da recusa. */
export function foraDoPeriodo({ entrada, saida }, agora, { antesMs = 0 } = {}) {
  if (agora.getTime() < entrada.getTime() - antesMs) return 'antes_da_entrada';
  return agora.getTime() > saida.getTime() ? 'depois_da_saida' : null;
}

const recusa = (campo) => ({ ok: false, campo });

/**
 * Confere o pedido de ajuste do anfitrião. Campo vazio ('' ou null) = voltar ao padrão.
 * Recusa horário malformado, limite fora de 1..30 e check-out que não fique depois do
 * check-in (só acontece em reserva de um dia só).
 */
export function validarAjuste(corpo, periodoBase) {
  const vazio = (valor) => valor === '' || valor === null || valor === undefined;

  const checkin = vazio(corpo?.checkin) ? null : lerHora(corpo.checkin);
  if (!vazio(corpo?.checkin) && checkin === null) return recusa('checkin');
  const checkout = vazio(corpo?.checkout) ? null : lerHora(corpo.checkout);
  if (!vazio(corpo?.checkout) && checkout === null) return recusa('checkout');
  const limitePessoas = vazio(corpo?.limitePessoas) ? null : lerLimite(corpo.limitePessoas);
  if (!vazio(corpo?.limitePessoas) && limitePessoas === null) return recusa('limitePessoas');

  const ajuste = { checkin, checkout, limitePessoas };
  const efetivo = periodoEfetivo(periodoBase, ajuste);
  if (efetivo.saida <= efetivo.entrada) return recusa('checkout');
  return { ok: true, ajuste };
}
