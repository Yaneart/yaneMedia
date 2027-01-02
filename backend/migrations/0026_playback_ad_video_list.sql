ALTER TABLE "playback_ad_settings" RENAME COLUMN "video_url" TO "video_urls";--> statement-breakpoint
ALTER TABLE "playback_ad_settings"
	ALTER COLUMN "video_urls" TYPE text[] USING (
		CASE WHEN "video_urls" IS NULL THEN ARRAY[]::text[] ELSE ARRAY["video_urls"] END
	);--> statement-breakpoint
ALTER TABLE "playback_ad_settings" ALTER COLUMN "video_urls" SET NOT NULL;
