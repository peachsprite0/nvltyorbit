CREATE TABLE `session_announcement_channels` (
	`guild_id` text NOT NULL,
	`category` text NOT NULL,
	`channel_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `category`)
);
