select json_build_object(
  'visible', not exists(select from hidden_presence where user_id=$1::uuid),
  'shareWatching', exists(select from shared_watching where user_id=$1::uuid),
  'items', coalesce(json_agg(json_build_object(
    'id', notification_id, 'read', notification_read,
    'userId', u.id, 'handle', u.handle, 'displayName', u.display_name,
    'acceptedAt', to_char(accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'requestedAt', to_char(requested_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ) order by coalesce(accepted_at,requested_at) desc), '[]')
)::text
from friendships join users u
  on u.id=case when accepted_at is null then requester_id else recipient_id end
where (recipient_id=$1::uuid and accepted_at is null)
   or (requester_id=$1::uuid and accepted_at is not null and not notification_read)
