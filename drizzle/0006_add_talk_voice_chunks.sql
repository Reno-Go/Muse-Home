ALTER TABLE `talk_requests` ADD COLUMN `voice_requested` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `talk_requests` ADD COLUMN `voice_state` text DEFAULT 'none' NOT NULL;
--> statement-breakpoint
ALTER TABLE `talk_requests` ADD COLUMN `voice_total` integer;
--> statement-breakpoint
ALTER TABLE `talk_requests` ADD COLUMN `voice_updated_at` integer;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `talk_voice_chunks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`request_id` integer NOT NULL,
	`seq` integer NOT NULL,
	`text` text NOT NULL,
	`blob_key` text NOT NULL,
	`content_type` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `talk_voice_chunks_request_seq` ON `talk_voice_chunks` (`request_id`,`seq`);
