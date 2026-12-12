PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_session_announcement_settings` (
	`guild_id` text PRIMARY KEY NOT NULL,
	`channel_id` text,
	`role_id` text,
	`enabled` integer DEFAULT true NOT NULL,
	`reminder_minutes` integer DEFAULT 15 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_session_announcement_settings`("guild_id", "channel_id", "role_id", "enabled", "reminder_minutes", "created_at", "updated_at") SELECT "guild_id", "channel_id", "role_id", "enabled", "reminder_minutes", "created_at", "updated_at" FROM `session_announcement_settings`;--> statement-breakpoint
DROP TABLE `session_announcement_settings`;--> statement-breakpoint
ALTER TABLE `__new_session_announcement_settings` RENAME TO `session_announcement_settings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;