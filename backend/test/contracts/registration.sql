-- Occupy the final UUID-dependent slug inside the same transaction.
create function exhaust_route() returns trigger language plpgsql as $$
begin
  if new.slug = 'full' then
    insert into media_works(media_ref, type, slug)
    values ('reserved', 'movie', 'full-' || right(new.media_ref, 8));
    return null;
  end if;
  return new;
end $$;
create trigger exhaust before insert on media_works for each row execute function exhaust_route();
insert into media_works(media_ref,type,slug) values ('year','movie','full-2026'),('kind','movie','full-movie');

create function fail_registration() returns trigger language plpgsql as $$
begin
  raise exception 'fixture failure';
end $$;
create trigger fail after insert on media_work_aliases for each row
when (new.namespace = 'tmdb' and new.value = '999') execute function fail_registration();
