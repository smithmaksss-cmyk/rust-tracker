-- Профили игроков внутри трекера: короткий кэш данных Steam. Ссылки на BattleMetrics больше не нужны.
create table tracker.profiles (steam_id text primary key, data jsonb not null, at timestamptz not null default now());
alter table tracker.profiles enable row level security;
alter table tracker.players drop column bm_url;
