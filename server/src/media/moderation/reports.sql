, page as (
 select * from content_reports
 where ($1::text is null or status=$1::text::report_status)
 and ($2::text is null or (created_at,report_id)<(
    coalesce((select created_at from content_reports where report_id=$3
              and date_trunc('milliseconds',created_at)=$2::text::timestamptz),
             $2::text::timestamptz),$3))
 order by created_at desc, report_id desc limit $4
)
select (jsonb_build_object(
 'reportId',r.report_id,'reporterUserId',r.reporter_user_id,
 'target',jsonb_strip_nulls(jsonb_build_object('type',r.target_type,'field',r.profile_field,
    case r.target_type when 'profile' then 'userId' when 'review' then 'reviewId' else 'commentId' end,r.target_id)),
 'reason',r.reason,'note',r.note,'status',r.status,'decision',r.decision,
 'decidedByUserId',r.decided_by_user_id,
 'decidedAt',to_char(r.decided_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'createdAt',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'updatedAt',to_char(r.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 || case when p.preview is null then '{}'::jsonb else jsonb_build_object('preview',p.preview) end
 || case when r.snapshot is null then '{}'::jsonb else jsonb_build_object('snapshot',r.snapshot) end
)::text from page r left join previews p on p.id=r.target_id
order by r.created_at desc,r.report_id desc
