SELECT jsonb_build_object('handle',handle,'displayName',display_name,'isAdmin',role='admin',
  'avatarUrl','/api/v1/profile-assets/avatar_' || avatar_asset_id || '.webp')::text
FROM (
  SELECT handle,display_name,role,avatar_asset_id,
    lower(regexp_replace(trim(display_name),'[[:space:]]+',' ','g')) AS name
  FROM users
) profiles
WHERE starts_with(handle,$1) OR strpos(name,lower($2))>0
ORDER BY CASE WHEN handle=$1 THEN 0 WHEN name=lower($2) THEN 1
              WHEN starts_with(handle,$1) THEN 2 WHEN starts_with(name,lower($2)) THEN 3
              ELSE 4 END, handle
LIMIT 20
