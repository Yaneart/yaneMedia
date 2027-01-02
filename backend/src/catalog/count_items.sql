select count(*)::int
from media_catalog_items i
join catalog_revisions r on r.id = i.revision_id
where r.status = 'published' and i.active and i.status = 'ready'
  and exists (
      select from media_collection_items e
      join media_collections c on c.id = e.collection_id and c.revision_id = e.revision_id
      where e.revision_id = i.revision_id and e.media_ref = i.media_ref
        and c.scope = 'catalog' and c.active
  )
