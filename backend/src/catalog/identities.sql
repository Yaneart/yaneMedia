select a.media_ref, a.external_media_ref
from media_catalog_identities a
join catalog_revisions r on r.id = a.revision_id
where r.status = 'published' and a.media_ref = any($1::text[])
