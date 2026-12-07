import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// O Postgres aceita no máximo 255 numa repetição de regex ({m,n}). Acima disso o
// CREATE TABLE passa, mas todo INSERT falha com o erro 2201B — foi o que derrubou a
// ativação do Face ID em 2026-12-07.
const REPETICAO_MAXIMA_DO_POSTGRES = 255;

const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

test('nenhuma regex do schema repete além do limite do Postgres', () => {
  const semComentarios = schema.replace(/--.*$/gm, '');
  const repeticoes = [...semComentarios.matchAll(/\{(\d+)(?:,(\d*))?\}/g)];

  const acimaDoLimite = repeticoes
    .filter(([, minimo, maximo]) => Math.max(Number(minimo), Number(maximo || 0)) > REPETICAO_MAXIMA_DO_POSTGRES)
    .map(([trecho]) => trecho);

  assert.ok(repeticoes.length > 0, 'o teste deveria encontrar repetições no schema');
  assert.deepEqual(acimaDoLimite, []);
});

test('credencial e chave pública limitam o tamanho com char_length', () => {
  assert.match(schema, /char_length\(credencial_id\) between 16 and 1400/);
  assert.match(schema, /char_length\(chave_publica\) between 60 and 1200/);
});
