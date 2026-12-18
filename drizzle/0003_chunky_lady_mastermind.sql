CREATE TABLE `admin_passkeys` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`credential_id` varchar(512) NOT NULL,
	`public_key` text NOT NULL,
	`counter` bigint unsigned NOT NULL DEFAULT 0,
	`transports` varchar(200),
	`name` varchar(100) NOT NULL,
	`last_used_at` datetime,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `admin_passkeys_id` PRIMARY KEY(`id`),
	CONSTRAINT `admin_passkeys_credential_id_unique` UNIQUE(`credential_id`)
);
