ALTER TYPE "public"."moderation_action" ADD VALUE 'posting_restrict';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'posting_restore';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'profile_field_remove';--> statement-breakpoint
ALTER TYPE "public"."moderation_target_type" ADD VALUE 'profile';--> statement-breakpoint
ALTER TABLE "content_reports" DROP CONSTRAINT "content_reports_target_id_format_check";--> statement-breakpoint
ALTER TABLE "content_reports" ADD COLUMN "profile_field" varchar(20);--> statement-breakpoint
ALTER TABLE "content_reports" ADD COLUMN "snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "moderation_events" ADD COLUMN "subject_user_id" uuid;--> statement-breakpoint
ALTER TABLE "moderation_events" ADD COLUMN "detail" varchar(300);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "posting_restricted_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_reports_target_status_index" ON "content_reports" USING btree ("target_type","target_id","status");--> statement-breakpoint
CREATE INDEX "moderation_events_subject_created_at_index" ON "moderation_events" USING btree ("subject_user_id","created_at");--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_profile_field_check" CHECK ("content_reports"."profile_field" is null or ("content_reports"."target_type"::text = 'profile' and "content_reports"."profile_field" in ('avatar', 'bio', 'handle', 'displayName')));--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_target_id_format_check" CHECK (("content_reports"."target_type" = 'review' and "content_reports"."target_id" ~ '^review_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') or ("content_reports"."target_type" = 'comment' and "content_reports"."target_id" ~ '^(comment|media_comment)_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') or ("content_reports"."target_type"::text = 'profile' and "content_reports"."target_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));