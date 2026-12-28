SELECT jsonb_build_object('data', jsonb_build_object(
  'displayName', display_name, 'handle', handle, 'bio', bio, 'isAdmin', role='admin',
  'joinedAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'email', email, 'emailVerified', email_verified_at IS NOT NULL,
  'avatarUrl', '/api/v1/profile-assets/avatar_' || avatar_asset_id || '.webp',
  'visibility', jsonb_build_object('ratings', ratings_public, 'favorites', favorites_public),
  'remainingChanges', jsonb_build_object(
    'displayName', CASE WHEN role <> 'admin' AND NOT profile_changes_unlimited
                        THEN greatest(0, display_name_change_limit-display_name_changes) END,
    'handle', CASE WHEN role <> 'admin' AND NOT profile_changes_unlimited
                   THEN greatest(0, handle_change_limit-handle_changes) END),
  'counts', jsonb_build_object(
    'ratings', (SELECT count(*) FROM ratings WHERE user_id=u.id),
    'favorites', (SELECT count(*) FROM favorites WHERE user_id=u.id),
    'reviews', (SELECT count(*) FROM reviews WHERE user_id=u.id AND deleted_at IS NULL),
    'comments', (SELECT count(*) FROM review_comments WHERE user_id=u.id AND deleted_at IS NULL)
              + (SELECT count(*) FROM media_comments WHERE user_id=u.id AND deleted_at IS NULL)))
  || CASE WHEN telegram_subject IS NOT NULL THEN '{"telegramLinked":true}'::jsonb ELSE '{}' END
  || CASE WHEN sponsor_since IS NOT NULL AND (sponsor_until IS NULL OR sponsor_until > statement_timestamp())
          THEN jsonb_build_object('isSponsor',true,'sponsorUntil',
                 to_char(sponsor_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
               || jsonb_strip_nulls(jsonb_build_object('avatarFrame', avatar_frame))
          ELSE '{}' END
)::text
FROM users u WHERE id=$1::uuid
