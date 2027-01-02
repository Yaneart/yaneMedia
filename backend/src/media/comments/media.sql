c.media_ref=$1 and c.publication_state='published'
 and (c.deleted_at is null or (c.parent_comment_id is null and exists(
 select from media_comments reply where reply.parent_comment_id=c.comment_id and reply.publication_state='published' and reply.deleted_at is null)))
 and (c.parent_comment_id is null or exists(select from media_comments root where root.comment_id=c.parent_comment_id and root.publication_state='published'))
