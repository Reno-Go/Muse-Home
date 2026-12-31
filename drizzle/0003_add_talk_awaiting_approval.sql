ALTER TABLE `talk_requests` ADD `awaiting_approval` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `talk_requests` ADD `awaiting_approval_at` integer;
