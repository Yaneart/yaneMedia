with stamp as (select date_trunc('milliseconds',clock_timestamp()) t),
 closed as (update content_reports set status=$1::text::report_status,decision=$2,
    decided_by_user_id=$3::text::uuid,decided_at=t,updated_at=t
 from stamp where status='open' and (report_id=$4 or target_id=$5) returning report_id,decided_at)
 insert into moderation_events(administrator_user_id,action,entity_id,decision,created_at)
 select $3::text::uuid,$6::text::moderation_action,report_id,$2,decided_at from closed returning entity_id
