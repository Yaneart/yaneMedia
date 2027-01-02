with page as (
select n.id,n.created_at,to_char(n.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'_'||n.id cursor,
json_build_object('id',n.id,'mediaRef',n.media_ref,'slug',w.slug,'event',event,'title',n.title,
'posterUrl',poster_url,'releaseDate',release_date,'season',season,'episode',episode,
'createdAt',to_char(n.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
'readAt',to_char(read_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) item
from release_notifications n join media_works w using(media_ref)
where user_id=$1::uuid and cleared_at is null and ($2::timestamptz is null or (n.created_at,n.id)<($2::timestamptz,$3::uuid))
order by n.created_at desc,n.id desc limit 31)
select json_build_object(
'items',array(select item from page order by created_at desc,id desc limit 30),
'next',case when (select count(*) from page)>30 then (select cursor from page order by created_at desc,id desc offset 29 limit 1) end,
'unreadCount',(select count(*) from release_notifications where user_id=$1::uuid and cleared_at is null and read_at is null),
'latestDelivery',(select json_build_object('id',id,'createdAt',to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
from release_notifications where user_id=$1::uuid order by created_at desc,id desc limit 1))::text
