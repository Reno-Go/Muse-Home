ALTER TABLE talk_requests ADD COLUMN inference_started_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN inference_done_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN tts_started_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN tts_done_at integer;
--> statement-breakpoint
ALTER TABLE homekit_accessories ADD COLUMN accessory_id text;
--> statement-breakpoint
ALTER TABLE light_links ADD COLUMN accessory_id text;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN lang text NOT NULL DEFAULT 'ja';
