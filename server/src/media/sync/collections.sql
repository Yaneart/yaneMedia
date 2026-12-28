with groups as (
  select * from jsonb_to_recordset($2::text::jsonb)
    as g(id text, kind media_type, title text, position integer, refs text[])
), saved as (
  insert into media_collections (revision_id, stable_id, scope, type, title, position)
  select $1::text::uuid, id, (case when kind is null then 'home' else 'catalog' end)::media_collection_scope,
    kind, title, position from groups
  returning revision_id, id, stable_id
)
insert into media_collection_items (revision_id, collection_id, media_ref, position)
select s.revision_id, s.id, ref, pos from saved s join groups g on s.stable_id=g.id,
  unnest(g.refs) with ordinality as members(ref,pos)
