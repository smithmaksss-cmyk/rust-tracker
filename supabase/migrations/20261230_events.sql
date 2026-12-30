-- События (зашёл, вышел, сменил сервер или ник, получил бан) и временные ссылки на отчёт.
alter table tracker.players add column notify boolean not null default false, add column told text, add column bans int;
create table tracker.events (
  id bigint generated always as identity primary key,
  player_id bigint not null references tracker.players on delete cascade,
  at timestamptz not null, kind text not null, text text not null default '', was text not null default '');
create index on tracker.events (at desc);
create index on tracker.events (player_id, at desc);
create table tracker.shares (hash text primary key, steam_id text not null, expires timestamptz not null);
alter table tracker.events enable row level security;
alter table tracker.shares enable row level security;
