CREATE TABLE "release_notification_checks" (
	"media_ref" varchar(64) PRIMARY KEY NOT NULL,
	"next_check_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"media_ref" varchar(64) NOT NULL,
	"event" varchar(40) NOT NULL,
	"event_key" varchar(80) NOT NULL,
	"title" varchar(320) NOT NULL,
	"poster_url" varchar(2048),
	"release_date" date NOT NULL,
	"season" integer,
	"episode" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"cleared_at" timestamp with time zone,
	"clear_batch" uuid,
	CONSTRAINT "release_notifications_delivery_unique" UNIQUE("user_id","media_ref","event_key")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "release_notifications_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "release_notification_checks" ADD CONSTRAINT "release_notification_checks_media_ref_media_works_media_ref_fk" FOREIGN KEY ("media_ref") REFERENCES "public"."media_works"("media_ref") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notifications" ADD CONSTRAINT "release_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notifications" ADD CONSTRAINT "release_notifications_media_ref_media_works_media_ref_fk" FOREIGN KEY ("media_ref") REFERENCES "public"."media_works"("media_ref") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "release_notifications_inbox_index" ON "release_notifications" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "release_notifications"."cleared_at" is null;--> statement-breakpoint
CREATE INDEX "favorites_media_ref_index" ON "favorites" USING btree ("media_ref");