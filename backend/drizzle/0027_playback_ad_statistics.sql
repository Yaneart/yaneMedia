CREATE TYPE "public"."playback_ad_outcome" AS ENUM('skip', 'complete', 'error');--> statement-breakpoint
CREATE TYPE "public"."playback_ad_placement" AS ENUM('preroll', 'midroll');--> statement-breakpoint
CREATE TABLE "playback_ad_clips" (
	"id" text PRIMARY KEY NOT NULL,
	"video_url" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playback_ad_impressions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"clip_id" text NOT NULL,
	"placement" "playback_ad_placement" NOT NULL,
	"started" boolean NOT NULL,
	"outcome" "playback_ad_outcome"
);
--> statement-breakpoint
ALTER TABLE "playback_ad_impressions" ADD CONSTRAINT "playback_ad_impressions_clip_id_playback_ad_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."playback_ad_clips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "playback_ad_impressions_clip_idx" ON "playback_ad_impressions" USING btree ("clip_id");--> statement-breakpoint
INSERT INTO "playback_ad_clips" ("id", "video_url")
SELECT encode(sha256(convert_to(url, 'UTF8')), 'hex'), url
FROM "playback_ad_settings"
CROSS JOIN LATERAL unnest("video_urls") AS clips(url)
ON CONFLICT DO NOTHING;
