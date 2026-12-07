// Área do hóspede (portal.html#portao=<token do portão>): a estadia numa página só.
// Datas e horários saem do próprio link; a situação do pré-check-in e do Face ID vem de
// /api/passkey ("opcoes"), que devolve só contagens (nenhum nome). O bloco do portão é o
// mesmo componente do guia (portao.js), com os mesmos ids.

import { celularJaAtivado, pedirOpcoes } from './passkey.js';
import { lerTokenDoHash } from './portao.js';

const FUSO = 'America/Sao_Paulo';
const DIA_MS = 24 * 60 * 60 * 1000;

/** Lê as datas de dentro do token. A assinatura é conferida só pelo servidor. */
export function lerEstadia(token) {
  if (typeof token !== 'string') return null;
  try {
    const base64 = token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const dados = JSON.parse(atob(base64));
    if (!Number.isInteger(dados?.e) || !Number.isInteger(dados?.s) || dados.s <= dados.e) return null;
    return { entrada: new Date(dados.e * 1000), saida: new Date(dados.s * 1000) };
  } catch {
    return null;
  }
}

/** 'antes', 'em_casa' ou 'encerrada'. */
export function faseDaEstadia(estadia, agora = new Date()) {
  if (agora < estadia.entrada) return 'antes';
  return agora < estadia.saida ? 'em_casa' : 'encerrada';
}

const formatoChave = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' });
const formatoDia = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, weekday: 'long', day: 'numeric', month: 'long' });
const formatoHora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Dias de calendário (em Brasília) de `de` até `ate`. */
export function diasEntre(de, ate) {
  const emUtc = (data) => {
    const [ano, mes, dia] = formatoChave.format(data).split('-').map(Number);
    return Date.UTC(ano, mes - 1, dia);
  };
  return Math.round((emUtc(ate) - emUtc(de)) / DIA_MS);
}

/** "sexta-feira, 18 de dezembro" */
export const diaPorExtenso = (data) => formatoDia.format(data);

/** "14h" ou "14h30" */
export function horaCurta(data) {
  const [hora, minuto] = formatoHora.format(data).split(':');
  return minuto === '00' ? `${Number(hora)}h` : `${Number(hora)}h${minuto}`;
}

export function duracaoDaEstadia(estadia) {
  const noites = diasEntre(estadia.entrada, estadia.saida);
  if (noites === 0) return 'Day use';
  return noites === 1 ? '1 noite' : `${noites} noites`;
}

/** O texto da pílula no topo da página. */
export function textoDaFase(estadia, agora = new Date()) {
  const fase = faseDaEstadia(estadia, agora);
  if (fase === 'encerrada') return 'Estadia encerrada';
  if (fase === 'em_casa') {
    return diasEntre(agora, estadia.saida) === 0
      ? `Check-out hoje, até as ${horaCurta(estadia.saida)}`
      : 'Vocês estão em casa';
  }
  const dias = diasEntre(agora, estadia.entrada);
  if (dias === 0) return `Check-in hoje, a partir das ${horaCurta(estadia.entrada)}`;
  return dias === 1 ? 'Chegada amanhã' : `Faltam ${dias} dias`;
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/**
 * Os três passos da estadia. `situacao` é { cadastrados, ativados } vindo do servidor
 * (null se não deu para consultar) e `celularAtivado` é o que este aparelho lembra.
 * Cada passo: { estado: 'feito' | 'agora' | 'depois', texto }.
 */
export function passosDaEstadia({ estadia, situacao, celularAtivado, agora = new Date() }) {
  const fase = faseDaEstadia(estadia, agora);
  const chegada = {
    estado: fase === 'antes' ? 'depois' : 'feito',
    texto:
      `Check-in a partir das ${horaCurta(estadia.entrada)} de ${diaPorExtenso(estadia.entrada)}. ` +
      'Na portaria, diga que vai para a casa 13, como convidado. ' +
      `Check-out até as ${horaCurta(estadia.saida)} de ${diaPorExtenso(estadia.saida)}.`,
  };
  if (!situacao) {
    const semDados = { estado: 'depois', texto: 'Não foi possível consultar agora.' };
    return { cadastro: semDados, faceId: semDados, chegada };
  }

  const cadastrados = situacao.cadastrados;
  const cadastro =
    cadastrados > 0
      ? { estado: 'feito', texto: `Feito: ${plural(cadastrados, 'pessoa', 'pessoas')} na lista da portaria.` }
      : {
          estado: 'agora',
          texto:
            'Pendente. Preencha pelo link de pré-check-in que a anfitriã enviou: ' +
            'é ele que libera os nomes na portaria e o Face ID do portão.',
        };

  let faceId;
  if (celularAtivado) {
    faceId = { estado: 'feito', texto: 'Este celular já abre o portão com o Face ID ou a digital.' };
  } else if (cadastrados === 0) {
    faceId = { estado: 'depois', texto: 'Fica disponível depois do pré-check-in.' };
  } else {
    faceId = {
      estado: 'agora',
      texto:
        `Ative este celular no bloco do portão, com o seu CPF. Cada hóspede ativa o próprio ` +
        `(${situacao.ativados} de ${cadastrados} já ${situacao.ativados === 1 ? 'ativou' : 'ativaram'}).`,
    };
  }
  return { cadastro, faceId, chegada };
}

// ── Página ───────────────────────────────────────────────────────────────────────

function iniciarPortal() {
  const titulo = document.querySelector('#portal-titulo');
  const datas = document.querySelector('#portal-datas');
  const pilula = document.querySelector('#portal-fase');
  const conteudo = document.querySelector('#portal-conteudo');
  const semLink = document.querySelector('#portal-sem-link');
  const obrigado = document.querySelector('#portal-obrigado');
  const painelPortao = document.querySelector('#portal-portao');
  const passos = {
    cadastro: document.querySelector('#portal-passo-cadastro'),
    faceId: document.querySelector('#portal-passo-faceid'),
    chegada: document.querySelector('#portal-passo-chegada'),
  };
  const estadoDoPortao = document.querySelector('#portao-estado');
  if (!titulo || !conteudo || !semLink || !passos.cadastro) return;

  let token = null;
  let estadia = null;
  let situacao = null;
  let lembrado = false;

  function desenhar() {
    const agora = new Date();
    const fase = faseDaEstadia(estadia, agora);
    const mesmoDia = diasEntre(estadia.entrada, estadia.saida) === 0;
    datas.textContent = mesmoDia
      ? `${diaPorExtenso(estadia.entrada)} · ${horaCurta(estadia.entrada)} às ${horaCurta(estadia.saida)} · ${duracaoDaEstadia(estadia)}`
      : `${diaPorExtenso(estadia.entrada)} a ${diaPorExtenso(estadia.saida)} · ${duracaoDaEstadia(estadia)}`;
    pilula.textContent = textoDaFase(estadia, agora);
    pilula.dataset.fase = fase;
    conteudo.dataset.fase = fase;
    titulo.textContent = fase === 'encerrada' ? 'Até a próxima' : 'Sua estadia';

    obrigado.hidden = fase !== 'encerrada';
    painelPortao.hidden = fase === 'encerrada';

    const resultado = passosDaEstadia({ estadia, situacao, celularAtivado: lembrado, agora });
    for (const [chave, passo] of Object.entries(resultado)) {
      passos[chave].dataset.estado = passo.estado;
      passos[chave].querySelector('p').textContent = passo.texto;
    }
  }

  async function consultar() {
    const pedido = token;
    const resultado = await pedirOpcoes(pedido);
    if (pedido !== token) return;
    situacao = resultado.ok
      ? { cadastrados: resultado.opcoes.cadastrados, ativados: resultado.opcoes.ativados, credenciais: resultado.opcoes.credenciais.length }
      : null;
    lembrado = celularJaAtivado(token) && (situacao?.credenciais ?? 0) > 0;
    desenhar();
  }

  function abrir() {
    token = lerTokenDoHash(window.location.hash);
    estadia = lerEstadia(token);
    const valido = Boolean(token && estadia);
    conteudo.hidden = !valido;
    semLink.hidden = valido;
    pilula.hidden = !valido;
    if (!valido) {
      titulo.textContent = 'Área do hóspede';
      datas.textContent = 'Abra esta página pelo link que a anfitriã enviou para a sua estadia.';
      return;
    }
    situacao = null;
    lembrado = false;
    desenhar();
    consultar();
  }

  // O componente do portão avisa por texto quando o celular é ativado: confere de novo.
  if (estadoDoPortao && typeof MutationObserver === 'function') {
    new MutationObserver(() => {
      if (token && celularJaAtivado(token) !== lembrado) consultar();
    }).observe(estadoDoPortao, { childList: true, characterData: true, subtree: true });
  }

  window.addEventListener('hashchange', abrir);
  abrir();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarPortal, { once: true });
  else iniciarPortal();
}
