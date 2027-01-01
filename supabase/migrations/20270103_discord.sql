-- Уведомления ещё и в личку Discord. alerts: в Telegram, discord: в Discord
alter table tracker.users add column discord boolean not null default false;
