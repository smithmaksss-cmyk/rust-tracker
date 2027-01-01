-- Проверка каждые 15 секунд. mark: последнее решение, где игрок; pulse: журнал перемен на 3 дня, чтобы видеть, какой источник быстрее.
alter table tracker.players add column mark jsonb;
create table tracker.pulse (player_id bigint not null references tracker.players on delete cascade, at timestamptz not null, steam text, presence text not null, site jsonb, place text not null);
create index on tracker.pulse (at);
alter table tracker.pulse enable row level security;
select cron.alter_job((select jobid from cron.job where jobname = 'tracker-poll'), schedule := '15 seconds');
