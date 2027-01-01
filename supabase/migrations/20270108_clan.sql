-- Служебный человек: в его списке люди клана SPQR, которых сайт клана показывает в блоке «Кто в игре». Войти под ним нельзя
with u as (insert into tracker.users (name, alerts, kinds) values ('Клан SPQR', false, '{}') returning id)
insert into tracker.settings (k, v) select 'clan_user', id::text from u;
