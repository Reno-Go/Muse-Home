CREATE TABLE IF NOT EXISTS `talk_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`nonce` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`user_message_id` integer NOT NULL,
	`reply_message_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer
);
