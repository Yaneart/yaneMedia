jsonb_build_object('id',id,'handle',handle,'displayName',display_name,'bio',bio,'role',role,
 'avatarUrl','/api/v1/profile-assets/avatar_' || avatar_asset_id || '.webp',
 'postingRestrictedUntil',to_char(posting_restricted_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'bannedAt',to_char(banned_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'bannedUntil',to_char(banned_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
