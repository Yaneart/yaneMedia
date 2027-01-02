select a.external_media_ref,
       i.media_ref, i.type::text, i.title, i.original_title, i.year, i.short_description,
       i.genres, i.rating, p.object_key as poster, p.width as poster_width, p.height as poster_height,
       b.object_key as backdrop, b.width as backdrop_width, b.height as backdrop_height
from media_catalog_identities a
join catalog_revisions r on r.id = a.revision_id
join media_catalog_items i using (revision_id, media_ref)
left join media_assets p on p.id = i.poster_asset_id
left join media_assets b on b.id = i.backdrop_asset_id
where r.status = 'published' and i.status = 'ready' and a.external_media_ref = any($1::text[])
