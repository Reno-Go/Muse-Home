DROP INDEX IF EXISTS `light_links_circuit_unique`;
--> statement-breakpoint
WITH RECURSIVE ordered AS (
	SELECT id, accessory_name, room_name, accessory_id,
		ROW_NUMBER() OVER (ORDER BY id) AS rn
	FROM light_links
),
walk(rn, id, keep, acc_ids, acc_names) AS (
	SELECT rn, id, 1,
		CASE WHEN accessory_id IS NOT NULL THEN char(31) || accessory_id || char(31) ELSE char(31) END,
		char(31) || accessory_name || char(30) || coalesce(room_name, '') || char(31)
	FROM ordered WHERE rn = 1
	UNION ALL
	SELECT o.rn, o.id,
		CASE WHEN (o.accessory_id IS NOT NULL AND instr(w.acc_ids, char(31) || o.accessory_id || char(31)) > 0)
			OR instr(w.acc_names, char(31) || o.accessory_name || char(30) || coalesce(o.room_name, '') || char(31)) > 0
		THEN 0 ELSE 1 END,
		CASE WHEN (o.accessory_id IS NOT NULL AND instr(w.acc_ids, char(31) || o.accessory_id || char(31)) > 0)
			OR instr(w.acc_names, char(31) || o.accessory_name || char(30) || coalesce(o.room_name, '') || char(31)) > 0
		THEN w.acc_ids
		WHEN o.accessory_id IS NOT NULL THEN w.acc_ids || o.accessory_id || char(31)
		ELSE w.acc_ids END,
		CASE WHEN (o.accessory_id IS NOT NULL AND instr(w.acc_ids, char(31) || o.accessory_id || char(31)) > 0)
			OR instr(w.acc_names, char(31) || o.accessory_name || char(30) || coalesce(o.room_name, '') || char(31)) > 0
		THEN w.acc_names
		ELSE w.acc_names || o.accessory_name || char(30) || coalesce(o.room_name, '') || char(31) END
	FROM walk w JOIN ordered o ON o.rn = w.rn + 1
)
DELETE FROM light_links WHERE id IN (SELECT id FROM walk WHERE keep = 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `light_links_accessory_unique` ON `light_links` (`accessory_name`, coalesce(`room_name`, ''));
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `light_links_accessory_id_unique` ON `light_links` (`accessory_id`) WHERE `accessory_id` IS NOT NULL;
