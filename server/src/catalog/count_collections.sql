select count(*)::int
from media_collections c
join catalog_revisions r on r.id = c.revision_id
where r.status = 'published' and c.active and c.scope = $1::text::media_collection_scope
  and ($2::text is null or c.type = $2::text::media_type)
  and (c.scope <> 'home' or c.type is null)
