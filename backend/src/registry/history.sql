with moved as (
    delete from history_items
    where media_ref = any($2) and ($3::text is null or user_id = $3::text::uuid)
    returning *
)
insert into history_items (user_id, media_ref, opened_at)
select user_id, $1, max(opened_at) from moved group by user_id
on conflict (user_id, media_ref) do update set opened_at = excluded.opened_at
where excluded.opened_at > history_items.opened_at
