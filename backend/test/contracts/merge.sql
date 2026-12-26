insert into media_works(media_ref,slug,type,created_at) values
('third','third','series','2024-01-01'),
('work_a','alpha','movie','2025-01-01 00:00:00.000999Z'),
('work_b','beta','movie','2025-01-01 00:00:00.000001Z'),
('work_c','gamma','movie','2024-12-31 23:59:59.999999Z'),
('conflict','conflict','anime','2024-01-01');
insert into media_work_aliases(namespace,value,media_ref) values
('tmdb','31','third'),('tmdb','32','work_a'),('tvdb','33','work_b'),
('kinopoisk','34','work_c'),('tvdb','35','conflict'),('wikidata','Q36','conflict');

update media_comments set deleted_at='2025-01-01' where parent_comment_id is null;
update friendships set watchlist=array['work_a',watchlist[1],'work_b','third',watchlist[2],'work_c'];
insert into telegram_bot_mutes select user_id,'third' from telegram_bot_mutes limit 1;
update continue_watching_items set season_number=2,episode_number=5,absolute_episode_number=15,
  position_seconds=91,duration_seconds=600,updated_at='2025-02-01 00:00:00.000002Z'
where source_ref='second' and user_id::text like '%2';
update ratings set updated_at='2025-02-01' where user_id::text like '%2';
-- With equal timestamps the higher source review ID must beat the target.
update reviews set updated_at='2025-02-01',
  review_id='review_00000000-0000-4000-8000-00000000000'||case title when 'first' then '1' else '2' end
where user_id::text like '%2';
update release_notifications set created_at='2025-02-01' where title='second';
update release_notifications set read_at='2025-02-01',created_at='2025-02-02' where title='first';
insert into release_notifications(user_id,media_ref,event,event_key,title,release_date,created_at)
select id,ref,'movie-today','extra',ref,'2025-02-01',stamp::timestamptz
from users cross join (values ('third','2025-01-01'),('work_00000000-0000-4000-8000-000000000002','2025-01-02')) t(ref,stamp);

-- The sequence survives rollback. Only the first attempt fails before the redirect.
create sequence attempts;
create function fail_redirect() returns trigger language plpgsql as $$
begin
  if nextval('attempts')=1 then
    if exists(select from media_comments where media_ref <> new.redirect_media_ref)
      or exists(select from media_work_aliases where media_ref=old.media_ref)
    then raise exception 'transfer incomplete'; end if;
    raise exception 'fixture failure';
  end if;
  return new;
end $$;
create trigger fail before update of redirect_media_ref on media_works
for each row execute function fail_redirect();

insert into media_works(media_ref,slug,type,redirect_media_ref) values
('cycle1','cycle1','anime','cycle2'),('cycle2','cycle2','anime','cycle1');
