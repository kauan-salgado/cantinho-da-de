-- Cantinho da Dê — banco do pré-check-in (cadastro de quem vai dormir na casa)
--
-- COMO RODAR (uma vez, no projeto do Supabase):
--   1. Abra o painel do Supabase > seu projeto > SQL Editor > "New query".
--   2. Cole ESTE ARQUIVO INTEIRO e clique em "Run".
--   3. Confira em Table Editor: tabelas `reservas`, `hospedes`, `passkeys`, `ativacoes_usadas` e
--      `passkey_tentativas`, todas com o selo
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

-- Face ID / biometria do portão (passkey, WebAuthn): uma linha por celular ativado.
-- Guarda só a CHAVE PÚBLICA do aparelho; a biometria nunca sai do celular.
--   * hóspede: `cpf` preenchido (o mesmo do pré-check-in); um celular por pessoa.
--   * família / bloqueio manual: `ativacao` preenchida (código de uso único gerado
--     pelo anfitrião no /links.html); o `unique` impede usar o mesmo link duas vezes.
-- Não referencia `reservas`: link de família não tem cadastro. A limpeza é feita pela
-- função registrar_pre_checkin (pessoa retirada da lista) e pelo "apagar" do servidor.
create table if not exists public.passkeys (
  id             uuid primary key default gen_random_uuid(),
  reserva_id     text not null check (reserva_id ~ '^\d{1,12}-\d{1,12}$'),
  cpf            text check (cpf is null or cpf ~ '^\d{11}$'),
  ativacao       text unique check (ativacao is null or char_length(ativacao) between 16 and 64),
  rotulo         text not null default '' check (char_length(rotulo) <= 80), -- nome mostrado ao anfitrião
  -- O tamanho vai em char_length: o Postgres recusa repetição acima de 255 numa regex
  -- (erro 2201B), e só reclama na hora do INSERT, não no CREATE TABLE.
  credencial_id  text not null unique
    constraint passkeys_credencial_id_check
    check (credencial_id ~ '^[A-Za-z0-9_-]+$' and char_length(credencial_id) between 16 and 1400),
  chave_publica  text not null -- SPKI em base64url
    constraint passkeys_chave_publica_check
    check (chave_publica ~ '^[A-Za-z0-9_-]+$' and char_length(chave_publica) between 60 and 1200),
  algoritmo      integer not null check (algoritmo in (-7, -257)), -- ES256 ou RS256
  criado_em      timestamptz not null default now(),
  ultimo_uso     timestamptz,
  check (cpf is not null or ativacao is not null),
  unique (reserva_id, cpf)
);

create index if not exists passkeys_reserva_id_idx on public.passkeys (reserva_id);

-- Bancos criados antes de 2026-12-07 têm as duas checagens na forma antiga (regex com
-- {16,1400}), que recusava todo INSERT. Este bloco troca pelas de cima; pode rodar de novo.
alter table public.passkeys drop constraint if exists passkeys_credencial_id_check;
alter table public.passkeys add constraint passkeys_credencial_id_check
  check (credencial_id ~ '^[A-Za-z0-9_-]+$' and char_length(credencial_id) between 16 and 1400);
alter table public.passkeys drop constraint if exists passkeys_chave_publica_check;
alter table public.passkeys add constraint passkeys_chave_publica_check
  check (chave_publica ~ '^[A-Za-z0-9_-]+$' and char_length(chave_publica) between 60 and 1200);

alter table public.passkeys enable row level security;
revoke all on table public.passkeys from anon, authenticated;

-- Convites já usados. Fica FORA da tabela passkeys de propósito: quando o anfitrião remove
-- um celular ("Liberar novo aparelho"), o convite antigo continua queimado e não ativa outro.
create table if not exists public.ativacoes_usadas (
  codigo    text primary key check (char_length(codigo) between 16 and 64),
  usado_em  timestamptz not null default now()
);

alter table public.ativacoes_usadas enable row level security;
revoke all on table public.ativacoes_usadas from anon, authenticated;

-- CPF errado ao ativar o Face ID. O servidor conta as da última hora POR RESERVA (não por
-- IP) e trava a ativação por CPF depois de 5: é o que impede adivinhar o CPF de um hóspede.
create table if not exists public.passkey_tentativas (
  id          bigint generated always as identity primary key,
  reserva_id  text not null check (reserva_id ~ '^\d{1,12}-\d{1,12}$'),
  em          timestamptz not null default now()
);

create index if not exists passkey_tentativas_reserva_idx on public.passkey_tentativas (reserva_id, em);

alter table public.passkey_tentativas enable row level security;

-- Ajuste por reserva, feito pelo anfitrião no /links.html: horário de check-in, horário de
-- check-out e limite de pessoas. Campo nulo = vale o padrão (14h, 11h, 6 pessoas).
-- O link do hóspede não muda: as funções consultam esta tabela pelo id da reserva.
-- Não referencia `reservas`: o ajuste costuma ser feito antes de existir cadastro.
create table if not exists public.ajustes_reserva (
  reserva_id      text primary key check (reserva_id ~ '^\d{1,12}-\d{1,12}$'),
  checkin         text check (checkin is null or checkin ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  checkout        text check (checkout is null or checkout ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  limite_pessoas  smallint check (limite_pessoas is null or limite_pessoas between 1 and 30),
  atualizado_em   timestamptz not null default now()
);

alter table public.ajustes_reserva enable row level security;
revoke all on table public.ajustes_reserva from anon, authenticated;
revoke all on table public.passkey_tentativas from anon, authenticated;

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
  v_id     text := p ->> 'id';
  v_total  integer;
  v_limite integer;
begin
  if v_id is null or v_id !~ '^\d{1,12}-\d{1,12}$' then
    raise exception 'reserva invalida' using errcode = '22023';
  end if;
  -- 6 pessoas por padrão; o anfitrião pode mudar o limite desta reserva (ajustes_reserva).
  select coalesce(
    (select a.limite_pessoas from public.ajustes_reserva a where a.reserva_id = v_id), 6
  ) into v_limite;
  if jsonb_typeof(p -> 'hospedes') is distinct from 'array'
     or jsonb_array_length(p -> 'hospedes') not between 1 and v_limite then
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

  -- Quem saiu da lista perde o Face ID do portão; quem continua mantém o celular ativado.
  delete from public.passkeys k
  where k.reserva_id = v_id
    and k.cpf is not null
    and not exists (
      select 1 from public.hospedes h where h.reserva_id = v_id and h.cpf = k.cpf
    );
  return v_total;
end;
$$;

-- Função "security definer" nasce executável por todo mundo: fechar e liberar só o servidor.
revoke all on function public.registrar_pre_checkin(jsonb) from public;
revoke all on function public.registrar_pre_checkin(jsonb) from anon, authenticated;
grant execute on function public.registrar_pre_checkin(jsonb) to service_role;

-- A API REST guarda o desenho do banco em memória; isto avisa que mudou (a função aparece na hora).
notify pgrst, 'reload schema';
