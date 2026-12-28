with incoming as (
  select item->>'mediaRef' as ref, a->>'key' as alias, a->>'provenance' as provenance
  from jsonb_array_elements($2::text::jsonb) item, jsonb_array_elements(item->'aliases') a
)
insert into media_catalog_identities (revision_id, media_ref, external_media_ref, provenance)
select $1::text::uuid, ref, alias, provenance from incoming
union all
select $1::text::uuid, media_ref, external_media_ref, provenance
from media_catalog_identities i join catalog_revisions r on r.id=i.revision_id
where r.status='published' and not exists (select from incoming where alias=i.external_media_ref)
returning media_ref, external_media_ref
