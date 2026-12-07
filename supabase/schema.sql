-- Cantinho da Dê — banco do pré-check-in (cadastro de quem vai dormir na casa)
--
-- COMO RODAR (uma vez, no projeto do Supabase):
--   1. Abra o painel do Supabase > seu projeto > SQL Editor > "New query".
--   2. Cole ESTE ARQUIVO INTEIRO e clique em "Run".
--   3. Confira em Table Editor: tabelas `reservas` e `hospedes`, as duas com o selo
--      "RLS enabled" e NENHUMA política (é assim mesmo: ver abaixo).
--   Pode rodar de novo sem medo: nada aqui apaga dado (só cria o que falta e recria a função).
--
-- QUEM ACESSA: só o servidor (Netlify Functions), com a chave service_role, que passa por
-- cima do RLS. O RLS fica LIGADO e SEM políticas de propósito: assim as chaves públicas
-- (anon / authenticated) não leem nem escrevem nada, mesmo que alguém descubra o endereço
-- do projeto. Além disso os privilégios dessas duas funções são revogados explicitamente.
--
-- O QUE GUARDA: nome e CPF de cada pessoa que vai dormir (para a portaria do condomínio e o
-- registro da hospedagem), e WhatsApp, e-mail e aceite de ofertas só do responsável.
-- Exclusão a pedido (LGPD): pela página /links.html ("apagar"), ou
--   delete from public.reservas where id = '<id>';   -- as pessoas vão junto (cascade)

create table if not exists public.reservas (
  id          text primary key check (id ~ '^\d{1,12}-\d{1,12}$'), -- "<entrada>-<saída>" em epoch s
  entrada     timestamptz not null,
  saida       timestamptz not null,
  chegada     text not null default '' check (chegada = '' or chegada ~ '^\d{2}:\d{2}$'),
  placa       text not null default '' check (char_length(placa) <= 60), -- uma ou mais: "ABC1D23, XYZ9K88"
  ocasiao     text not null default '' check (char_length(ocasiao) <= 80),
  enviado_em  timestamptz not null default now(),
  check (saida > entrada)
);

create table if not exists public.hospedes (
  id                uuid primary key default gen_random_uuid(),
  reserva_id        text not null references public.reservas (id) on delete cascade,
  -- Posição na lista enviada (1 = responsável). Não está no contrato original: existe só
  -- para devolver as pessoas na ordem em que foram digitadas (criado_em é igual para todas,
  -- porque entram na mesma transação).
  ordem             smallint not null default 1,
  nome              text not null check (char_length(nome) between 5 and 80),
  cpf               text not null check (cpf ~ '^\d{11}$'),
  responsavel       boolean not null default false,
  whatsapp          text check (whatsapp is null or whatsapp ~ '^\d{10,13}$'),
  email             text check (email is null or char_length(email) <= 120),
  aceita_ofertas    boolean not null default false,
  consentimento_em  timestamptz not null,
  criado_em         timestamptz not null default now(),
  unique (reserva_id, cpf)
);

create index if not exists hospedes_reserva_id_idx on public.hospedes (reserva_id);
create index if not exists reservas_saida_idx on public.reservas (saida);

-- RLS ligado, sem nenhuma política: só a service_role (que ignora RLS) enxerga as linhas.
alter table public.reservas enable row level security;
alter table public.hospedes enable row level security;

revoke all on table public.reservas from anon, authenticated;
revoke all on table public.hospedes from anon, authenticated;

-- Gravação atômica do cadastro de uma reserva: cria/atualiza a reserva, apaga as pessoas
-- antigas e insere as novas. Ou entra tudo, ou não muda nada. Reenviar substitui.
-- Chamada pelo servidor: POST /rest/v1/rpc/registrar_pre_checkin  com  {"p": {...}}
--   p = { id, entrada, saida, chegada, placa, ocasiao, enviado_em,
--         hospedes: [ { nome, cpf, responsavel, whatsapp, email, aceita_ofertas, consentimento_em } ] }
-- Devolve a quantidade de pessoas gravadas.
create or replace function public.registrar_pre_checkin(p jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id    text := p ->> 'id';
  v_total integer;
begin
  if v_id is null or v_id !~ '^\d{1,12}-\d{1,12}$' then
    raise exception 'reserva invalida' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'hospedes') is distinct from 'array'
     or jsonb_array_length(p -> 'hospedes') not between 1 and 6 then
    raise exception 'lista de hospedes invalida' using errcode = '22023';
  end if;

  -- O upsert trava a linha da reserva: dois envios simultâneos da mesma reserva entram em fila.
  insert into public.reservas (id, entrada, saida, chegada, placa, ocasiao, enviado_em)
  values (
    v_id,
    (p ->> 'entrada')::timestamptz,
    (p ->> 'saida')::timestamptz,
    coalesce(p ->> 'chegada', ''),
    coalesce(p ->> 'placa', ''),
    coalesce(p ->> 'ocasiao', ''),
    coalesce((p ->> 'enviado_em')::timestamptz, now())
  )
  on conflict (id) do update set
    entrada    = excluded.entrada,
    saida      = excluded.saida,
    chegada    = excluded.chegada,
    placa      = excluded.placa,
    ocasiao    = excluded.ocasiao,
    enviado_em = excluded.enviado_em;

  delete from public.hospedes where reserva_id = v_id;

  insert into public.hospedes
    (reserva_id, ordem, nome, cpf, responsavel, whatsapp, email, aceita_ofertas, consentimento_em)
  select
    v_id,
    t.posicao::smallint,
    t.h ->> 'nome',
    t.h ->> 'cpf',
    coalesce((t.h ->> 'responsavel')::boolean, false),
    nullif(t.h ->> 'whatsapp', ''),
    nullif(t.h ->> 'email', ''),
    coalesce((t.h ->> 'aceita_ofertas')::boolean, false),
    coalesce((t.h ->> 'consentimento_em')::timestamptz, now())
  from jsonb_array_elements(p -> 'hospedes') with ordinality as t (h, posicao);

  get diagnostics v_total = row_count;
  return v_total;
end;
$$;

-- Função "security definer" nasce executável por todo mundo: fechar e liberar só o servidor.
revoke all on function public.registrar_pre_checkin(jsonb) from public;
revoke all on function public.registrar_pre_checkin(jsonb) from anon, authenticated;
grant execute on function public.registrar_pre_checkin(jsonb) to service_role;

-- A API REST guarda o desenho do banco em memória; isto avisa que mudou (a função aparece na hora).
notify pgrst, 'reload schema';
