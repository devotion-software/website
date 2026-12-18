ALTER TABLE `monitor_projects` ADD `version_url` varchar(500);--> statement-breakpoint
ALTER TABLE `monitor_state` ADD `version` longtext;--> statement-breakpoint
ALTER TABLE `monitor_state` ADD `version_checked_at` datetime;