-- Что бот отправил в личку: чтобы убрать сообщения об игроке, когда его убрали из трекера. todo: 'delete' — удалить, 'edit' — переписать без него
create table tracker.sent (
  id bigint generated always as identity primary key, user_id bigint not null references tracker.users on delete cascade,
  via text not null, chat text not null, msg text not null, at timestamptz not null default now(),
  parts jsonb not null, players bigint[] not null, todo text, tries int not null default 0);
create index on tracker.sent using gin (players);
create index on tracker.sent (id) where todo is not null;
alter table tracker.sent enable row level security;
