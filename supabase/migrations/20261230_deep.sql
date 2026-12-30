-- Глубокая статистика: часы, счётчики Rust по дням, друзья на том же сервере.
alter table tracker.players add column mins int, add column deep_at timestamptz, add column stats_at timestamptz, add column friends jsonb, add column friends_at timestamptz;
create table tracker.stats_log (
  player_id bigint not null references tracker.players on delete cascade, day date not null,
  base jsonb not null, data jsonb not null, mins int, primary key (player_id, day));
create table tracker.mates (
  player_id bigint not null references tracker.players on delete cascade, steam_id text not null,
  nick text not null, avatar text not null default '', first timestamptz not null, last timestamptz not null, minutes int not null default 0,
  primary key (player_id, steam_id));
alter table tracker.stats_log enable row level security;
alter table tracker.mates enable row level security;
delete from tracker.profiles;
