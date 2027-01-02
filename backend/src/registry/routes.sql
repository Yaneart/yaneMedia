-- $4 requests one full identity. Batch lookups only need the terminal routes.
with recursive inputs(locator, namespace, value) as (
    select * from unnest($1::text[], $2::text[], $3::text[])
), roots as (
    select i.locator, w.media_ref, w.redirect_media_ref, w.slug, w.type
    from inputs i
    left join media_work_aliases a on a.namespace = i.namespace and a.value = i.value
    join media_works w on w.media_ref = case when i.namespace is null then i.locator else a.media_ref end
        or (i.namespace is null and w.slug = i.locator)
    limit case when $4 then 1 end
), routes(locator, ref, target, slug, kind) as (
    select * from roots
    union all
    select r.locator, w.media_ref, w.redirect_media_ref, w.slug, w.type
    from routes r left join media_works w on w.media_ref = r.target
    where r.target is not null and (not $4 or r.target <> '')
) cycle ref set cyclic using path
select r.locator, r.ref, r.slug, r.kind::text, r.cyclic, a.namespace, a.value
from routes r
left join media_work_aliases a on $4 and a.media_ref = r.ref
where r.target is null or r.cyclic or ($4 and r.target = '')
