-- Слежение за всей командой: в сообщении будет счёт, сколько её людей сейчас на сервере. common: команда из общего списка
create table tracker.team_watch (
  user_id bigint not null references tracker.users on delete cascade,
  common boolean not null, grp text not null, primary key (user_id, common, grp));
alter table tracker.team_watch enable row level security;
