-- Вход через Telegram, личные списки игроков и общий, уведомления каждому свои.
create table tracker.users (
  id bigint generated always as identity primary key,
  tg_id bigint unique, name text not null default '', owner boolean not null default false,
  alerts boolean not null default true, kinds text[] not null default '{join,leave,move,nick,ban}',
  off_since timestamptz, created timestamptz not null default now());
insert into tracker.users (name, owner) values ('Владелец', true);

alter table tracker.tokens add column user_id bigint references tracker.users on delete cascade;
update tracker.tokens set user_id = (select id from tracker.users where owner);

-- user_id пуст: общий список, его видят и меняют все
create table tracker.lists (
  user_id bigint references tracker.users on delete cascade,
  player_id bigint not null references tracker.players on delete cascade,
  grp text not null default '', note text not null default '', at timestamptz not null default now(),
  unique nulls not distinct (user_id, player_id));
create index on tracker.lists (player_id);
insert into tracker.lists (user_id, player_id, grp, note, at) select u.id, p.id, p.grp, p.note, p.created from tracker.players p, tracker.users u where u.owner;

create table tracker.alerts (
  user_id bigint not null references tracker.users on delete cascade,
  player_id bigint not null references tracker.players on delete cascade, primary key (user_id, player_id));
insert into tracker.alerts select u.id, p.id from tracker.players p, tracker.users u where u.owner and p.notify;

-- Игрока убрали из всех списков: неделю храним историю, потом удаляем
alter table tracker.players add column idle_since timestamptz;

-- Вход: код из ссылки на бота и ключ браузера. Хранятся только отпечатки
create table tracker.tg_logins (
  start text primary key, browser text not null unique, link_user bigint references tracker.users on delete cascade, ip text not null,
  tg_id bigint, name text, code text, open text unique, tries int not null default 0, expires timestamptz not null);

alter table tracker.users enable row level security;
alter table tracker.lists enable row level security;
alter table tracker.alerts enable row level security;
alter table tracker.tg_logins enable row level security;

-- Ключ, по которому бот SPQR узнаёт трекер. У бота лежит только отпечаток, и наоборот (bot_peer)
insert into tracker.settings values ('bot_key', encode(extensions.gen_random_bytes(32), 'hex'));
