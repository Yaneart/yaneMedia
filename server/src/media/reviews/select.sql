select r.review_id, r.media_ref, r.user_id::text, r.title, r.body, r.is_spoiler,
    r.publication_state='published' as published, v.value as rating,
    to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created,
    to_char(r.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated,
    u.handle, u.display_name, u.role='admin' as admin, u.avatar_asset_id::text as avatar,
    (select count(*) from review_comments c where c.review_id=r.review_id
        and c.deleted_at is null and c.publication_state='published') as comments
from reviews r
left join users u on u.id=r.user_id
left join ratings v on v.user_id=r.user_id and v.media_ref=r.media_ref
