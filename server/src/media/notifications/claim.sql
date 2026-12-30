with due as (
  select d.notification_id, d.session_hash from push_deliveries d
  where d.available_at <= now()
  order by d.available_at limit 30 for update skip locked
), claimed as (
  delete from push_deliveries d using due
  where (d.notification_id, d.session_hash) = (due.notification_id, due.session_hash)
  returning d.*
)
select n.id::text, d.session_hash::text as "sessionHash", p.endpoint, p.auth, p.p256dh, w.slug, n.event,
  n.title, n.season, n.episode, n.poster_url as "posterUrl", artwork.source_url as "backdropUrl",
  d.release_date::text as "releaseDate",
  greatest(0, floor(extract(epoch from (((d.release_date + case n.event when 'movie-today' then 1 when 'movie-soon' then -2 else 0 end)::timestamp at time zone 'Europe/Moscow') - now()))))::int as ttl,
  (s.expires_at > now() and p.vapid_public_key = $1
    and u.push_notifications_enabled and u.release_notifications_enabled
    and not ('release.push' = any(u.muted_notifications))
    and (u.banned_at is null or u.banned_until <= now()) and n.release_date = d.release_date
    and n.cleared_at is null and w.redirect_media_ref is null
    and exists (select 1 from favorites f where f.user_id = u.id and f.media_ref = n.media_ref)) as "canSend"
from claimed d join release_notifications n on n.id = d.notification_id
join push_subscriptions p on p.session_hash = d.session_hash
join sessions s on s.token_hash = p.session_hash and s.user_id = n.user_id
join users u on u.id = n.user_id join media_works w on w.media_ref = n.media_ref
left join lateral (
  select asset.source_url from media_work_aliases alias
  join media_catalog_identities identity on identity.external_media_ref = alias.namespace || ':' || alias.value
  join catalog_revisions revision on revision.id = identity.revision_id and revision.status = 'published'
  join media_catalog_items item on item.revision_id = revision.id and item.media_ref = identity.media_ref
  join media_assets asset on asset.id = item.backdrop_asset_id
  where alias.media_ref = n.media_ref and item.active and item.status = 'ready'
  order by alias.namespace, alias.value limit 1
) artwork on true
