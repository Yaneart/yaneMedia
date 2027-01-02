SELECT (jsonb_build_object(
  'displayName', display_name, 'handle', handle, 'bio', bio, 'isAdmin', role='admin',
  'joinedAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'avatarUrl', '/api/v1/profile-assets/avatar_' || avatar_asset_id || '.webp',
  'visibility', jsonb_build_object('ratings', ratings_public, 'favorites', favorites_public),
  'counts', jsonb_build_object(
    'ratings', CASE WHEN ratings_public THEN (SELECT count(*) FROM ratings WHERE user_id=u.id) END,
    'favorites', CASE WHEN favorites_public THEN (SELECT count(*) FROM favorites WHERE user_id=u.id) END,
    'reviews', (SELECT count(*) FROM reviews WHERE user_id=u.id
                AND publication_state='published' AND deleted_at IS NULL),
    'comments', (SELECT count(*) FROM review_comments c JOIN reviews r USING(review_id)
                 WHERE c.user_id=u.id AND c.publication_state='published' AND c.deleted_at IS NULL
                   AND r.publication_state='published' AND r.deleted_at IS NULL)
              + (SELECT count(*) FROM media_comments c WHERE c.user_id=u.id
                   AND c.publication_state='published' AND c.deleted_at IS NULL
                   AND (c.parent_comment_id IS NULL OR EXISTS (
                     SELECT FROM media_comments p WHERE p.comment_id=c.parent_comment_id
                       AND p.publication_state='published')))))
  || CASE WHEN sponsor_since IS NOT NULL AND (sponsor_until IS NULL OR sponsor_until > statement_timestamp())
          THEN jsonb_strip_nulls(jsonb_build_object('isSponsor',true,'avatarFrame',avatar_frame))
          ELSE '{}' END)::text
FROM users u WHERE lower(handle)=$1
