with page as (
    select c.id, c.revision_id, c.stable_id, c.title, c.position
    from media_collections c
    join catalog_revisions r on r.id = c.revision_id
    where r.status = 'published' and c.active and c.scope = $1::text::media_collection_scope
      and ($2::text is null or c.type = $2::text::media_type)
      and (c.scope <> 'home' or (c.type is null and (c.stable_id like 'kids-%') = $3))
    order by c.position, c.stable_id
    limit $4 offset $5
)
select c.stable_id, c.title as collection_title, c.position, e.position as media_position,
       i.media_ref, i.type::text, i.title, i.original_title, i.year, i.short_description,
       i.genres, i.rating, p.object_key as poster, p.width as poster_width, p.height as poster_height,
       b.object_key as backdrop, b.width as backdrop_width, b.height as backdrop_height
from page c
join media_collection_items e on e.collection_id = c.id and e.revision_id = c.revision_id
join media_catalog_items i on i.revision_id = e.revision_id and i.media_ref = e.media_ref
left join media_assets p on p.id = i.poster_asset_id
left join media_assets b on b.id = i.backdrop_asset_id
where i.active and i.status = 'ready'
order by c.position, c.stable_id, e.position, i.media_ref
