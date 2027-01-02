-- За людьми клана следят только сенаторы и выше, граждане видят всех остальных
alter table tracker.users add column senior boolean not null default false;
-- Аккаунты Steam граждан. Список присылает SPQR раз в 10 минут
create table tracker.clan_members (steam_id text primary key);
alter table tracker.clan_members enable row level security;
create function tracker.may(p_user bigint, p_steam text) returns boolean language sql stable set search_path = '' as $$
  select not exists (select 1 from tracker.clan_members where steam_id = p_steam) or exists (select 1 from tracker.users where id = p_user and (owner or senior)) $$;
