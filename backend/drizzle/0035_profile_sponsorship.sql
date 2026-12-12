CREATE TYPE "public"."sponsor_frame" AS ENUM('gold', 'aurora', 'ruby');--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'sponsor_grant';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'sponsor_remove';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sponsor_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sponsor_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_frame" "sponsor_frame";