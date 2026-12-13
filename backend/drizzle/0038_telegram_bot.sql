CREATE TABLE "telegram_bot_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"chat_id" varchar(16),
	"link_hash" varchar(64),
	"link_expires_at" timestamp with time zone,
	"mode" varchar(8) DEFAULT 'off' NOT NULL,
	"enabled_at" timestamp with time zone,
	"last_digest_on" date,
	CONSTRAINT "telegram_bot_accounts_chat_id_unique" UNIQUE("chat_id"),
	CONSTRAINT "telegram_bot_accounts_link_hash_unique" UNIQUE("link_hash")
);
--> statement-breakpoint
CREATE TABLE "telegram_bot_deliveries" (
	"notification_id" uuid NOT NULL,
	"release_date" date NOT NULL,
	CONSTRAINT "telegram_bot_deliveries_notification_id_release_date_pk" PRIMARY KEY("notification_id","release_date")
);
--> statement-breakpoint
CREATE TABLE "telegram_bot_mutes" (
	"user_id" uuid NOT NULL,
	"media_ref" varchar(64) NOT NULL,
	CONSTRAINT "telegram_bot_mutes_user_id_media_ref_pk" PRIMARY KEY("user_id","media_ref")
);
--> statement-breakpoint
ALTER TABLE "telegram_bot_accounts" ADD CONSTRAINT "telegram_bot_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_bot_deliveries" ADD CONSTRAINT "telegram_bot_deliveries_notification_id_release_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."release_notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_bot_mutes" ADD CONSTRAINT "telegram_bot_mutes_user_id_telegram_bot_accounts_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."telegram_bot_accounts"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_bot_mutes" ADD CONSTRAINT "telegram_bot_mutes_media_ref_media_works_media_ref_fk" FOREIGN KEY ("media_ref") REFERENCES "public"."media_works"("media_ref") ON DELETE no action ON UPDATE no action;