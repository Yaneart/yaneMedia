CREATE TABLE "hidden_presence" (
	"user_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "friendships" ADD COLUMN "notification_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "friendships" ADD COLUMN "notification_read" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "friendships" SET "notification_read" = true WHERE "accepted_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "hidden_presence" ADD CONSTRAINT "hidden_presence_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
