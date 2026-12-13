ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN "pending_email" varchar(254);--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD COLUMN "pending_password_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "telegram_subject" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "registered_with_telegram" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "users_telegram_subject_unique" ON "users" USING btree ("telegram_subject");