ALTER TABLE light_settings ADD COLUMN sync_enabled integer NOT NULL DEFAULT 1;
--> statement-breakpoint
UPDATE light_settings SET sync_enabled = CASE WHEN sync_interval_min > 0 THEN 1 ELSE 0 END;
--> statement-breakpoint
UPDATE light_settings SET sync_interval_min = 5 WHERE sync_interval_min <= 0;
