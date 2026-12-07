// Base de hóspedes: junta por CPF as pessoas de todas as reservas com pré-check-in.
// Função pura sobre o que `banco.listar` devolve; não toca no banco nem guarda nada.
// A mesma pessoa em duas estadias vira UMA linha, com o histórico dela.

/** 'futura' (ainda vai chegar), 'em_casa' (estadia em andamento) ou 'passou'. */
export function situacaoDaEstadia({ entrada, saida }, agora) {
  const instante = agora.getTime();
  if (instante < new Date(entrada).getTime()) return 'futura';
  return instante < new Date(saida).getTime() ? 'em_casa' : 'passou';
}

const ORDEM_DA_SITUACAO = Object.freeze({ em_casa: 0, futura: 1, passou: 2 });

function resumirPessoa(cpf, registros, agora) {
  // Do mais recente para o mais antigo: contato e consentimento valem os mais novos.
  const recentes = [...registros].sort((a, b) => b.estadia.entrada.localeCompare(a.estadia.entrada));
  const primeiroCom = (campo) => recentes.find((r) => r.pessoa[campo])?.pessoa[campo] ?? '';
  const estadias = recentes.map((r) => ({ ...r.estadia, responsavel: r.pessoa.responsavel === true }));
  const situacoes = estadias.map((e) => situacaoDaEstadia(e, agora));
  const situacao = ['em_casa', 'futura', 'passou'].find((s) => situacoes.includes(s));
  return {
    cpf,
    nome: recentes[0].pessoa.nome,
    whatsapp: primeiroCom('whatsapp'),
    email: primeiroCom('email'),
    // O consentimento que vale é o da estadia mais recente (a pessoa pode ter mudado de ideia).
    aceitaOfertas: recentes[0].pessoa.aceitaOfertas === true,
    situacao,
    estadias,
  };
}

/**
 * @param {Array} reservas  o que `banco.listar` devolve (cada uma com `pessoas`)
 * @param {Date} agora
 * @returns {Array} uma entrada por CPF: quem está em casa, depois quem vai chegar,
 *   depois quem já passou (da saída mais recente para a mais antiga).
 */
export function montarBase(reservas, agora) {
  const porCpf = new Map();
  for (const reserva of Array.isArray(reservas) ? reservas : []) {
    const pessoas = Array.isArray(reserva?.pessoas) ? reserva.pessoas : [];
    const estadia = {
      reservaId: reserva.reservaId,
      entrada: reserva.entrada,
      saida: reserva.saida,
      ocasiao: reserva.ocasiao ?? '',
      pessoas: pessoas.length,
    };
    for (const pessoa of pessoas) {
      if (typeof pessoa?.cpf !== 'string' || typeof pessoa?.nome !== 'string') continue;
      porCpf.set(pessoa.cpf, [...(porCpf.get(pessoa.cpf) ?? []), { pessoa, estadia }]);
    }
  }

  return [...porCpf.entries()]
    .map(([cpf, registros]) => resumirPessoa(cpf, registros, agora))
    .sort(
      (a, b) =>
        ORDEM_DA_SITUACAO[a.situacao] - ORDEM_DA_SITUACAO[b.situacao] ||
        b.estadias[0].saida.localeCompare(a.estadias[0].saida) ||
        a.nome.localeCompare(b.nome, 'pt-BR'),
    );
}
