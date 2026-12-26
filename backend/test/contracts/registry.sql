insert into media_works (media_ref, slug, type, redirect_media_ref, created_at)
values ('work_00000000-0000-4000-8000-000000000001','first','anime',null,'2025-01-01 00:00:00.000002Z'),
       ('work_00000000-0000-4000-8000-000000000002','second','series',null,'2025-01-01 00:00:00.000001Z');

insert into media_work_aliases (namespace,value,media_ref)
select case slug when 'first' then 'aniList' else 'imdb' end,
       case slug when 'first' then '42' else 'tt1234567' end, media_ref from media_works;

insert into users (id,handle,display_name)
values ('10000000-0000-4000-8000-000000000001','fixture_one','One'),
       ('10000000-0000-4000-8000-000000000002','fixture_two','Two');

create temp view pairs as
select id as owner, media_ref, slug, case slug when 'first' then '2025-02-01 00:00:00.000001Z'::timestamptz
  else '2025-02-01 00:00:00.000002Z'::timestamptz end as stamp from users cross join media_works;

insert into history_items (user_id,media_ref,opened_at) select owner,media_ref,stamp from pairs;
insert into favorites (user_id,media_ref,added_at) select owner,media_ref,stamp from pairs;
insert into ratings (user_id,media_ref,value,updated_at)
select owner,media_ref,case slug when 'first' then 5 else 8 end,stamp from pairs;
insert into continue_watching_items (user_id,media_ref,source_ref,position_seconds,updated_at)
select owner,media_ref,slug,60,'2025-02-01' from pairs;
insert into reviews (user_id,media_ref,title,body,updated_at)
select owner,media_ref,slug,'A valid review body for the registry fixture.',stamp from pairs;
insert into release_notifications (user_id,media_ref,event,event_key,title,release_date)
select owner,media_ref,'movie-today','event',slug,'2025-02-01' from pairs;
insert into telegram_bot_deliveries select id,release_date from release_notifications;
insert into telegram_bot_accounts (user_id) select id from users;
insert into telegram_bot_mutes select owner,media_ref from pairs where slug='second';
insert into friendships (requester_id,recipient_id,accepted_at,watchlist)
select a.id,b.id,now(),array(select media_ref from media_works order by slug desc)
from users a join users b on a.id < b.id;
insert into media_comments (media_ref,user_id,body)
select media_ref,owner,'root' from pairs where slug='second' order by owner limit 1;
insert into media_comments (media_ref,user_id,body,parent_comment_id,publication_state)
select media_ref,id,'reply',comment_id,'moderation_hidden' from media_comments join users on id <> user_id;
insert into comment_reply_notifications (comment_id,target_id,recipient_id)
select c.comment_id,p.comment_id,p.user_id from media_comments c join media_comments p on p.comment_id=c.parent_comment_id;
insert into sessions (token_hash,user_id,expires_at) select repeat(md5(id::text),2),id,'2025-03-01' from users;
insert into push_subscriptions (session_hash,endpoint,auth,p256dh,vapid_public_key)
select token_hash,'https://example.invalid/' || user_id,'unused','unused','unused' from sessions;
insert into push_deliveries (notification_id,session_hash,release_date)
select n.id,s.token_hash,n.release_date from release_notifications n join sessions s using (user_id);
insert into media_work_aliases (namespace,value,media_ref)
select 'tvdb','17',media_ref from media_works where slug='second';
