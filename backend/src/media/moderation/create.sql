, stamp as (select date_trunc('milliseconds',clock_timestamp()) as t)
 insert into content_reports(
   reporter_user_id,target_type,target_id,reason,note,profile_field,snapshot,created_at,updated_at)
 select $1::text::uuid,$2::text::moderation_target_type,$3,$4::text::report_reason,$5,$6,preview,t,t
 from previews cross join stamp where id=$3
 on conflict (reporter_user_id,target_type,target_id) where reporter_user_id is not null and status='open' do nothing
 returning report_id,to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
