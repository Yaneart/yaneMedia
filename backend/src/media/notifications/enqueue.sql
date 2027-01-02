with inserted as (
  insert into release_notifications (user_id, media_ref, event, event_key, title, poster_url, release_date, season, episode)
  select u.id, f.media_ref, $1, $2, $3,
    $4, $5::date, $6, $7
  from favorites f join users u on u.id = f.user_id
  where f.media_ref = $8 and u.release_notifications_enabled
    and (u.banned_at is null or u.banned_until <= now())
  order by u.id for share of u
  on conflict (user_id, media_ref, event_key) do update set
    release_date = excluded.release_date, title = excluded.title, poster_url = excluded.poster_url,
    created_at = now(), read_at = null, cleared_at = null, clear_batch = null
  where release_notifications.release_date <> excluded.release_date
  returning id, user_id, release_date
), queued as (
  insert into push_deliveries (notification_id, session_hash, release_date, available_at)
  select i.id, p.session_hash, i.release_date, clock_timestamp() + interval '5 seconds'
  from inserted i join users u on u.id = i.user_id
  join sessions s on s.user_id = i.user_id and s.expires_at > now()
  join push_subscriptions p on p.session_hash = s.token_hash
  where p.vapid_public_key = $9 and u.push_notifications_enabled
    and not ('release.push' = any(u.muted_notifications))
  for key share of p
  on conflict (notification_id, session_hash) do update set
    release_date = excluded.release_date, available_at = excluded.available_at
)
select i.id::text, i.user_id::text, not ('release.site' = any(u.muted_notifications)) as popup
from inserted i join users u on u.id = i.user_id
