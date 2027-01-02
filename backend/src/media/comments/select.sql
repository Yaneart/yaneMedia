select c.comment_id, c.user_id::text, c.body, c.deleted_at is not null as deleted,
    to_char(c.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created,
    to_char(c.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated,
    u.handle, u.display_name, u.role='admin' as admin, u.avatar_asset_id::text as avatar,
