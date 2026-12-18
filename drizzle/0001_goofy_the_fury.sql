CREATE TABLE `monitor_checks` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`project_id` bigint unsigned NOT NULL,
	`checked_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`state` varchar(10) NOT NULL,
	`http_status` int,
	`ms` int,
	`error` varchar(300),
	CONSTRAINT `monitor_checks_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `monitor_projects` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(100) NOT NULL,
	`icon` varchar(50),
	`health_url` varchar(500),
	`health_token` varchar(200),
	`github_repo` varchar(200),
	`sentry_project` varchar(100),
	`coolify_uuid` varchar(64),
	`enabled` boolean NOT NULL DEFAULT true,
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `monitor_projects_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `monitor_state` (
	`project_id` bigint unsigned NOT NULL,
	`health` longtext,
	`fail_count` int NOT NULL DEFAULT 0,
	`down_since` datetime,
	`alerted_down` boolean NOT NULL DEFAULT false,
	`deps` longtext,
	`deps_checked_at` datetime,
	`alerted_vulns` longtext,
	`sentry` longtext,
	`sentry_checked_at` datetime,
	`coolify` longtext,
	`coolify_checked_at` datetime,
	`alerted_deployment` varchar(64),
	CONSTRAINT `monitor_state_project_id` PRIMARY KEY(`project_id`)
);
--> statement-breakpoint
ALTER TABLE `monitor_checks` ADD CONSTRAINT `monitor_checks_project_id_monitor_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `monitor_projects`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `monitor_state` ADD CONSTRAINT `monitor_state_project_id_monitor_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `monitor_projects`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `monitor_checks_project_time_idx` ON `monitor_checks` (`project_id`,`checked_at`);--> statement-breakpoint
CREATE INDEX `monitor_checks_time_idx` ON `monitor_checks` (`checked_at`);