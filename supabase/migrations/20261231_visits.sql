-- История серверов: кто, когда и под каким ником был на сервере. person: постоянный номер игрока у источника, от ника не зависит.
create table tracker.venues (id bigint primary key, addr text not null default '', name text not null default '', checked timestamptz, back_to timestamptz, fresh_at timestamptz);
create index on tracker.venues (addr);
create table tracker.people (id bigint not null, nick text not null, first timestamptz not null, last timestamptz not null, primary key (id, nick));
create table tracker.visits (person bigint not null, start timestamptz not null, venue bigint not null, stop timestamptz, seen timestamptz not null, primary key (person, start, venue));
create index on tracker.visits (venue, start);
create index on tracker.visits (venue) where stop is null;
create table tracker.person_info (id bigint primary key, at timestamptz not null default now(), data jsonb not null);
create table tracker.guesses (player_id bigint not null references tracker.players on delete cascade, person bigint not null, session_id bigint not null, primary key (player_id, person, session_id));
alter table tracker.servers add column venue bigint;
alter table tracker.players add column person bigint, add column person_how text not null default '', add column person_not bigint, add column visits_at timestamptz;
create unique index on tracker.players (person) where person is not null;
alter table tracker.sessions add column tried boolean not null default false;

-- Единая история игрока: сеансы с сервера точнее, поэтому наши записи из Steam за то же время не показываем
create view tracker.timeline with (security_invoker = true) as
  select s.id::text as id, s.player_id, s.place, s.label, s.start, s.last from tracker.sessions s join tracker.players p on p.id = s.player_id
  where p.person is null or not exists (select 1 from tracker.visits v where v.person = p.person
    and v.start < s.last + interval '3 minutes' and coalesce(v.stop, v.seen) > s.start - interval '3 minutes')
  union all
  select 'v' || v.venue || '-' || extract(epoch from v.start)::bigint, p.id, coalesce(nullif(n.addr, ''), 'v' || v.venue), coalesce(n.name, ''), v.start, coalesce(v.stop, v.seen)
  from tracker.players p join tracker.visits v on v.person = p.person left join tracker.venues n on n.id = v.venue;

alter table tracker.venues enable row level security;
alter table tracker.people enable row level security;
alter table tracker.visits enable row level security;
alter table tracker.person_info enable row level security;
alter table tracker.guesses enable row level security;

-- Загрузка прошлых месяцев и сверка последних часов
select cron.schedule('tracker-history', '* * * * *', $$
  select net.http_post(
    url := 'https://rlhlyzhqyvzfaqqrbokh.supabase.co/functions/v1/api',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron', (select v from tracker.settings where k = 'cron_secret')),
    body := '{"job":"history"}'::jsonb, timeout_milliseconds := 100000)
$$);
