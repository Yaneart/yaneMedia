c.review_id=$1 and c.deleted_at is null and c.publication_state='published'
 and exists(select from reviews where review_id=$1 and publication_state='published' and deleted_at is null)
