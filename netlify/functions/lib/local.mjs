// Cerca do portão: o comando só segue para a Tuya se o celular estiver perto da casa.
//
// As coordenadas da casa ficam em variáveis de ambiente (CASA_LAT, CASA_LNG), nunca no
// código: o repositório é público. CASA_RAIO_M é opcional (padrão 100 m).
// A posição do hóspede vem do navegador e NÃO é gravada em lugar nenhum: daqui só sai
// "dentro/fora do raio" e a distância arredondada, para o log.
// Limite conhecido: quem falsifica o GPS do próprio aparelho passa por esta conferência.
// Ela barra o uso distraído ou de longe, não um ataque; link, período e Face ID continuam valendo.

export const RAIO_PADRAO_M = 100;
export const RAIO_MINIMO_M = 20;
export const RAIO_MAXIMO_M = 1000;
/** Acima disto o aparelho não sabe onde está bem o bastante para decidir. */
export const PRECISAO_MAXIMA_M = 100;
const RAIO_DA_TERRA_M = 6_371_000;
const PASSO_DO_LOG_M = 10;

const numeroEntre = (valor, minimo, maximo) =>
  typeof valor === 'number' && Number.isFinite(valor) && valor >= minimo && valor <= maximo;

/** Aceita só texto com número decimal simples ("-15.123456"); nada de vazio ou notação. */
function lerNumeroDoEnv(texto) {
  if (typeof texto !== 'string' || !/^-?\d{1,4}(\.\d{1,12})?$/.test(texto.trim())) return null;
  return Number(texto.trim());
}

/** Coordenadas da casa a partir do env, ou null se faltarem ou estiverem fora de faixa. */
export function lerCasa(env) {
  const lat = lerNumeroDoEnv(env.CASA_LAT);
  const lng = lerNumeroDoEnv(env.CASA_LNG);
  if (!numeroEntre(lat, -90, 90) || !numeroEntre(lng, -180, 180)) return null;
  const temRaio = env.CASA_RAIO_M !== undefined && env.CASA_RAIO_M !== '';
  const raio = temRaio ? lerNumeroDoEnv(env.CASA_RAIO_M) : RAIO_PADRAO_M;
  if (!numeroEntre(raio, RAIO_MINIMO_M, RAIO_MAXIMO_M)) return null;
  return { lat, lng, raio };
}

/** Posição enviada pelo celular: { lat, lng, precisao } em graus e metros, ou null. */
export function lerLocal(valor) {
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return null;
  const { lat, lng, precisao } = valor;
  if (!numeroEntre(lat, -90, 90) || !numeroEntre(lng, -180, 180)) return null;
  if (!numeroEntre(precisao, 0, 10_000_000)) return null;
  return { lat, lng, precisao };
}

/** Distância em metros entre dois pontos (haversine). */
export function distanciaEmMetros(a, b) {
  const rad = (graus) => (graus * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * RAIO_DA_TERRA_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Decide se o celular está perto o bastante.
 * @returns {{ ok: true, distancia: number } | { ok: false, motivo: string, distancia?: number }}
 *   `distancia` já vem arredondada (de 10 em 10 m), pronta para o log.
 */
export function conferirLocal(casa, valor) {
  const local = lerLocal(valor);
  if (!local) return { ok: false, motivo: 'localizacao_necessaria' };
  if (local.precisao > PRECISAO_MAXIMA_M) return { ok: false, motivo: 'localizacao_imprecisa' };
  const metros = distanciaEmMetros(casa, local);
  const distancia = Math.round(metros / PASSO_DO_LOG_M) * PASSO_DO_LOG_M;
  return metros <= casa.raio ? { ok: true, distancia } : { ok: false, motivo: 'longe_do_portao', distancia };
}
