ALTER TYPE "public"."moderation_action" ADD VALUE 'profile_identity_edit';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'profile_identity_grant';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'profile_identity_unlimited';--> statement-breakpoint
ALTER TYPE "public"."moderation_action" ADD VALUE 'profile_change_request_reject';--> statement-breakpoint
CREATE TABLE "profile_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"field" varchar(20) NOT NULL,
	"value" varchar(50) NOT NULL,
	"reason" varchar(1000) NOT NULL,
	"status" varchar(10) DEFAULT 'open' NOT NULL,
	"decision" varchar(1000),
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_change_requests_field_check" CHECK ("profile_change_requests"."field" in ('displayName', 'handle')),
	CONSTRAINT "profile_change_requests_decision_check" CHECK (("profile_change_requests"."status" = 'open' and "profile_change_requests"."decision" is null and "profile_change_requests"."decided_at" is null)
        or ("profile_change_requests"."status" in ('resolved', 'rejected') and "profile_change_requests"."decision" is not null and "profile_change_requests"."decided_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "banned_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "display_name_change_limit" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "handle_change_limit" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "profile_changes_unlimited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_change_requests" ADD CONSTRAINT "profile_change_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "profile_change_requests_open_field_unique" ON "profile_change_requests" USING btree ("user_id","field") WHERE "profile_change_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "profile_change_requests_queue_index" ON "profile_change_requests" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "profile_change_requests_user_index" ON "profile_change_requests" USING btree ("user_id","field","created_at","id");