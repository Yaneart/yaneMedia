CREATE TABLE "push_deliveries" (
	"notification_id" uuid NOT NULL,
	"session_hash" char(64) NOT NULL,
	"release_date" date NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_deliveries_notification_id_session_hash_pk" PRIMARY KEY("notification_id","session_hash")
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"session_hash" char(64) PRIMARY KEY NOT NULL,
	"endpoint" text NOT NULL,
	"auth" text NOT NULL,
	"p256dh" text NOT NULL,
	"vapid_public_key" text NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "push_notifications_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_notification_id_release_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."release_notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_session_hash_push_subscriptions_session_hash_fk" FOREIGN KEY ("session_hash") REFERENCES "public"."push_subscriptions"("session_hash") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_session_hash_sessions_token_hash_fk" FOREIGN KEY ("session_hash") REFERENCES "public"."sessions"("token_hash") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_deliveries_available_index" ON "push_deliveries" USING btree ("available_at");--> statement-breakpoint
CREATE INDEX "push_deliveries_subscription_index" ON "push_deliveries" USING btree ("session_hash");