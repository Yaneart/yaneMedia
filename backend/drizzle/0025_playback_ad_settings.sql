CREATE TABLE "playback_ad_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"video_url" text,
	"preroll_enabled" boolean NOT NULL,
	"midroll_enabled" boolean NOT NULL,
	"skip_after_seconds" integer NOT NULL,
	"midroll_interval_minutes" integer NOT NULL,
	CONSTRAINT "playback_ad_settings_singleton" CHECK ("playback_ad_settings"."id" = 1)
);
