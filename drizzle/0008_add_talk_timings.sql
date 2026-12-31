ALTER TABLE talk_requests ADD COLUMN spawned_at INTEGER;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN reply_saved_at INTEGER;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN agent_ms INTEGER;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN tts_ms INTEGER;
