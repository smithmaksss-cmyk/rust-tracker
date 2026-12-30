-- Структура базы трекера. Схема tracker не видна через открытый API Supabase:
-- к ней обращается только функция api.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create schema if not exists tracker;
revoke all on schema tracker from public, anon, authenticated;
create table tracker.settings (k text primary key, v text not null);
create table tracker.tokens (hash text primary key, created timestamptz not null default now(), used timestamptz not null default now());
create table tracker.login_fails (ip text not null, at timestamptz not null default now());
create table tracker.servers (id bigint generated always as identity primary key, name text not null, host text not null, port int not null, ip text, up boolean, online int, slots int, checked timestamptz, unique (host, port));
create table tracker.places (addr text primary key, name text not null default '', checked timestamptz not null default now());
create table tracker.players (id bigint generated always as identity primary key, steam_id text not null unique check (steam_id ~ '^7656119[0-9]{10}$'), nick text not null, grp text not null default '', note text not null default '', bm_url text not null default '', avatar text not null default '', is_public boolean, state text not null default 'new', presence text not null default '', session_id bigint, created timestamptz not null default now(), checked timestamptz);
create table tracker.nicks (player_id bigint not null references tracker.players on delete cascade, nick text not null, first timestamptz not null default now(), last timestamptz not null default now(), primary key (player_id, nick));
create table tracker.sessions (id bigint generated always as identity primary key, player_id bigint not null references tracker.players on delete cascade, place text not null, label text not null, start timestamptz not null, last timestamptz not null);
create index on tracker.sessions (player_id, last desc);
create index on tracker.login_fails (at);

do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'tracker' loop execute format('alter table tracker.%I enable row level security', t); end loop;
end $$;

insert into tracker.settings values ('cron_secret', encode(extensions.gen_random_bytes(32), 'hex'));

-- Проверка игроков каждые 2 минуты
select cron.schedule('tracker-poll', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://rlhlyzhqyvzfaqqrbokh.supabase.co/functions/v1/api',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron', (select v from tracker.settings where k = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 100000)
$$);
select cron.schedule('tracker-clean', '17 4 * * *', $$delete from cron.job_run_details where end_time < now() - interval '3 days'$$);
