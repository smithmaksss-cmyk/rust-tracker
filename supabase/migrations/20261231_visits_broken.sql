-- У источника встречаются битые сеансы длиной в недели. Серверы Rust перезапускаются каждый день, поэтому дольше 36 часов сеанс не бывает.
create function tracker.drop_broken_visit() returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(new.stop, new.seen) - new.start > interval '36 hours' then return null; end if;
  return new;
end $$;
revoke all on function tracker.drop_broken_visit() from public;
create trigger drop_broken before insert or update on tracker.visits for each row execute function tracker.drop_broken_visit();
