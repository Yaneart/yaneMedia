select w.media_ref as "mediaRef", w.type::text, tmdb.value as tmdb, imdb.value as imdb,
  coalesce(shiki.value, mal.value) as shikimori
from media_works w
left join release_notification_checks checks on checks.media_ref = w.media_ref
left join media_work_aliases tmdb on tmdb.media_ref = w.media_ref and tmdb.namespace = 'tmdb'
left join media_work_aliases imdb on imdb.media_ref = w.media_ref and imdb.namespace = 'imdb'
left join media_work_aliases shiki on shiki.media_ref = w.media_ref and shiki.namespace = 'shikimori'
left join media_work_aliases mal on mal.media_ref = w.media_ref and mal.namespace = 'myAnimeList'
where w.media_ref > $1 and w.redirect_media_ref is null
  and (checks.next_check_at is null or checks.next_check_at <= now())
  and ((w.type = 'anime' and coalesce(shiki.value, mal.value) is not null)
    or (w.type <> 'anime' and coalesce(tmdb.value, imdb.value) is not null))
  and exists (select 1 from favorites f join users u on u.id = f.user_id
    where f.media_ref = w.media_ref and u.release_notifications_enabled)
order by w.media_ref limit 30
