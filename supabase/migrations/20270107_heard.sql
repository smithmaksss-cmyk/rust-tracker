-- О ком человеку сообщает бот. off_at: когда перестал сообщать. Через минуту после этого бот убирает из чата сообщения об игроке
create table tracker.heard (
  user_id bigint not null references tracker.users on delete cascade, player_id bigint not null references tracker.players on delete cascade,
  off_at timestamptz, primary key (user_id, player_id));
alter table tracker.heard enable row level security;
-- Кого отключили до этого обновления, а сообщения о них ещё в чате
insert into tracker.heard (user_id, player_id, off_at)
  select distinct s.user_id, p.id, now() from tracker.sent s cross join unnest(s.players) x join tracker.players p on p.id = x
  where not exists (select 1 from tracker.alerts a where a.user_id = s.user_id and a.player_id = p.id)
    and not exists (select 1 from tracker.team_watch w join tracker.lists l on l.grp = w.grp and l.user_id is not distinct from case when w.common then null else w.user_id end where w.user_id = s.user_id and l.player_id = p.id);
