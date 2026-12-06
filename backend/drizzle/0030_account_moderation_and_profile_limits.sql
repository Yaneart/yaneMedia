ALTER TYPE "public"."moderation_action" ADD VALUE 'account_ban';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'account_unban';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "banned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "display_name_changes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "handle_changes" integer DEFAULT 0 NOT NULL;