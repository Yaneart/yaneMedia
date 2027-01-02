select c.comment_id, left(c.body,160) as preview, m.slug,
    to_char(c.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created,
    u.handle, u.display_name, u.avatar_asset_id::text as avatar, count(*) over() as total
from comment_reply_notifications n
join media_comments c using(comment_id)
join media_comments target on target.comment_id=n.target_id and target.user_id=n.recipient_id
join media_comments root on root.comment_id=c.parent_comment_id
join media_works m on m.media_ref=c.media_ref and m.redirect_media_ref is null
join users u on u.id=c.user_id
where n.recipient_id=$1::text::uuid and ($2::text is null or c.comment_id=$2)
    and c.deleted_at is null and c.publication_state='published'
    and target.deleted_at is null and target.publication_state='published'
    and root.deleted_at is null and root.publication_state='published'
    and not exists(select from user_blocks where
        (blocker_id=u.id and blocked_id=n.recipient_id)
        or (blocker_id=n.recipient_id and blocked_id=u.id))
order by c.created_at desc, c.comment_id desc
limit 50
