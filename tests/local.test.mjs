import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRECISAO_MAXIMA_M,
  RAIO_PADRAO_M,
  conferirLocal,
  distanciaEmMetros,
  lerCasa,
  lerLocal,
} from '../netlify/functions/lib/local.mjs';
import { PRECISAO_MAXIMA_M as PRECISAO_DA_PAGINA } from '../portao.js';

// Pontos inventados no meio do Atlântico.
const CASA = { lat: 0, lng: -25, raio: 100 };

test('distância: um grau de latitude dá cerca de 111 km, e o mesmo ponto dá zero', () => {
  assert.equal(distanciaEmMetros(CASA, CASA), 0);
  const km = distanciaEmMetros({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }) / 1000;
  assert.ok(Math.abs(km - 111.19) < 0.1, String(km));
  const leste = distanciaEmMetros({ lat: 60, lng: 0 }, { lat: 60, lng: 1 }) / 1000;
  assert.ok(Math.abs(leste - 55.6) < 0.2, String(leste));
});

test('lerCasa exige latitude e longitude válidas e usa 100 m por padrão', () => {
  assert.deepEqual(lerCasa({ CASA_LAT: '0.5', CASA_LNG: '-25.25' }), { lat: 0.5, lng: -25.25, raio: RAIO_PADRAO_M });
  assert.equal(lerCasa({ CASA_LAT: '0.5', CASA_LNG: '-25.25', CASA_RAIO_M: '250' }).raio, 250);
  for (const env of [{}, { CASA_LAT: '0.5' }, { CASA_LAT: '', CASA_LNG: '-25' }, { CASA_LAT: '0,5', CASA_LNG: '-25' }, { CASA_LAT: '0.5', CASA_LNG: '200' }]) {
    assert.equal(lerCasa(env), null, JSON.stringify(env));
  }
});

test('lerLocal devolve só lat, lng e precisão', () => {
  assert.deepEqual(lerLocal({ lat: 0, lng: -25, precisao: 8, extra: 'x' }), { lat: 0, lng: -25, precisao: 8 });
  assert.equal(lerLocal({ lat: 0, lng: -25, precisao: Infinity }), null);
});

test('conferirLocal: limite exato do raio e da precisão', () => {
  assert.equal(conferirLocal(CASA, { lat: 0, lng: -25, precisao: PRECISAO_MAXIMA_M }).ok, true);
  assert.equal(conferirLocal(CASA, { lat: 0, lng: -25, precisao: PRECISAO_MAXIMA_M + 0.1 }).motivo, 'localizacao_imprecisa');
  assert.deepEqual(conferirLocal(CASA, { lat: 0.0005, lng: -25, precisao: 5 }), { ok: true, distancia: 60 });
  assert.deepEqual(conferirLocal(CASA, { lat: 0.002, lng: -25, precisao: 5 }), { ok: false, motivo: 'longe_do_portao', distancia: 220 });
  assert.deepEqual(conferirLocal(CASA, undefined), { ok: false, motivo: 'localizacao_necessaria' });
});

test('página e servidor usam o mesmo limite de precisão', () => {
  assert.equal(PRECISAO_DA_PAGINA, PRECISAO_MAXIMA_M);
});
