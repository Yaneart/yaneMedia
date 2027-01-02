CREATE TABLE "comment_reply_notifications" (
	"comment_id" varchar(50) PRIMARY KEY NOT NULL,
	"target_id" varchar(50) NOT NULL,
	"recipient_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comment_reply_notifications" ADD CONSTRAINT "comment_reply_notifications_comment_id_media_comments_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."media_comments"("comment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_reply_notifications" ADD CONSTRAINT "comment_reply_notifications_target_id_media_comments_comment_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."media_comments"("comment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_reply_notifications" ADD CONSTRAINT "comment_reply_notifications_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_reply_recipient" ON "comment_reply_notifications" USING btree ("recipient_id");