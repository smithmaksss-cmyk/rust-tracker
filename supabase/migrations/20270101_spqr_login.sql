-- Человек в трекере — это его Discord на сайте SPQR: через сайт и через бота он попадает в один и тот же аккаунт.
alter table tracker.users add column discord_id text unique;
alter table tracker.tg_logins add column who jsonb;
