CREATE TABLE IF NOT EXISTS `light_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`real_link` integer DEFAULT 0 NOT NULL,
	`bed_on` integer DEFAULT 1 NOT NULL,
	`sofa_on` integer DEFAULT 1 NOT NULL,
	`main_on` integer DEFAULT 1 NOT NULL,
	`sync_interval_min` integer DEFAULT 5 NOT NULL,
	`last_sync_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `light_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`circuit` text NOT NULL,
	`accessory_name` text NOT NULL,
	`room_name` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `homekit_accessories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`room_name` text,
	`kind` text,
	`is_on` integer,
	`reachable` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `light_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`nonce` text NOT NULL,
	`kind` text NOT NULL,
	`circuit` text,
	`target_on` integer,
	`state` text DEFAULT 'pending' NOT NULL,
	`ok` integer,
	`note` text,
	`awaiting_approval` integer DEFAULT 0 NOT NULL,
	`awaiting_approval_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer
);
