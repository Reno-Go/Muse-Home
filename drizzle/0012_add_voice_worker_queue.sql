ALTER TABLE talk_requests ADD COLUMN voice_requested_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN voice_deadline_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN voice_claimed_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN voice_claim_expires_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN voice_claim_id text;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN voice_attempts integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN voice_completed_at integer;
