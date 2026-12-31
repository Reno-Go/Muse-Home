ALTER TABLE talk_requests ADD COLUMN awaiting_approval_light integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN route text;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN light_choice_shown_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN light_choice_picked_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN light_job_id integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN light_job_started_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN light_job_done_at integer;
--> statement-breakpoint
ALTER TABLE talk_requests ADD COLUMN light_job_ok integer;
--> statement-breakpoint
ALTER TABLE light_requests ADD COLUMN approval_cleared_at integer;
--> statement-breakpoint
ALTER TABLE light_requests ADD COLUMN finished_at integer;
