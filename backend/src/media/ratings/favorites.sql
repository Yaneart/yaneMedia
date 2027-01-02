select media_ref,0,
    to_char(added_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),''
from favorites where user_id=$1::text::uuid
and ($2::text is null or (added_at,media_ref)<(coalesce((
    select added_at from favorites where length($2::text)=24
    and user_id=$1::text::uuid and media_ref=$3
    and date_trunc('milliseconds',added_at)=$2::text::timestamptz
),$2::text::timestamptz),$3))
order by added_at desc,media_ref desc limit $4
