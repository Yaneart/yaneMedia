select (jsonb_build_object('id',e.id,'action',e.action,'entityId',e.entity_id,
 'decision',e.decision,'detail',e.detail,
 'createdAt',to_char(e.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 || case when $1::text is null then jsonb_build_object('administrator',a.handle,'subject',s.handle)
    else '{}'::jsonb end)::text
from moderation_events e
left join users a on a.id=e.administrator_user_id
left join users s on s.id=e.subject_user_id
where ($4::text is null or e.subject_user_id=$4::text::uuid or
 (e.subject_user_id is null and (
   exists(select from reviews where review_id=e.entity_id and user_id=$4::text::uuid)
   or exists(select from review_comments where comment_id=e.entity_id and user_id=$4::text::uuid)
   or exists(select from media_comments where comment_id=e.entity_id and user_id=$4::text::uuid))))
 and ($1::text is null or (e.subject_user_id=$1::text::uuid and e.action in (
 'review_hide','review_restore','comment_hide','comment_restore','posting_restrict','posting_restore',
 'profile_field_remove','account_ban','account_unban','profile_identity_edit','profile_identity_grant',
 'profile_identity_unlimited','profile_change_request_reject')))
order by e.created_at desc,e.id desc limit $2 offset $3
