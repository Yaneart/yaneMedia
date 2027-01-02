with incoming as (
  select * from jsonb_to_recordset($2::text::jsonb) as x(
    "mediaRef" text, type media_type, title text, "originalTitle" text, year integer,
    "shortDescription" text, genres text[], rating jsonb, poster uuid, backdrop uuid)
)
insert into media_catalog_items (revision_id, media_ref, type, title, original_title, year,
  short_description, genres, rating, poster_asset_id, backdrop_asset_id, status, active)
select $1::text::uuid, "mediaRef", type, title, "originalTitle", year, "shortDescription",
  genres, (rating->>'value')::float8, poster, backdrop, 'ready'::media_catalog_item_status, true
from incoming
union all
select $1::text::uuid, media_ref, type, title, original_title, year, short_description,
  genres, rating, poster_asset_id, backdrop_asset_id, i.status, false
from media_catalog_items i join catalog_revisions r on r.id=i.revision_id
where r.status='published' and not exists (select from incoming where "mediaRef"=i.media_ref)
