with targets as (
 select review_id as id, 'review' as kind, user_id, title, body, media_ref, review_id,
        publication_state::text as state, deleted_at from reviews
 union all
 select c.comment_id, 'comment', c.user_id, r.title, c.body, r.media_ref, r.review_id,
        c.publication_state::text, c.deleted_at from review_comments c join reviews r using(review_id)
 union all
 select comment_id, 'comment', user_id, null, body, media_ref, null, publication_state::text,
        deleted_at from media_comments
 union all
 select id::text, 'profile', id, display_name, bio, null, null, 'published', null from users
), previews as (
 select t.id, jsonb_build_object(
   'id',t.id,'kind',t.kind,'authorUserId',t.user_id,'handle',u.handle,'title',t.title,
   'body',t.body,'mediaRef',t.media_ref,'reviewId',t.review_id,
   'avatarUrl',case when t.kind='profile' then '/api/v1/profile-assets/avatar_'||u.avatar_asset_id||'.webp' end,
   'visibility',case when t.deleted_at is not null then 'deleted' else t.state end
 ) as preview,t.state,t.deleted_at from targets t left join users u on u.id=t.user_id
)
