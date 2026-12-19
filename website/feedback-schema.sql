CREATE DATABASE IF NOT EXISTS tcube_feedback
    DEFAULT CHARACTER SET utf8mb4
    DEFAULT COLLATE utf8mb4_unicode_ci;

USE tcube_feedback;

CREATE TABLE IF NOT EXISTS feedback_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    kind ENUM('bug', 'feature', 'ux', 'other') NOT NULL DEFAULT 'feature',
    platform ENUM('ALL', 'Win', 'Mac') NOT NULL DEFAULT 'ALL',
    title VARCHAR(120) NOT NULL,
    description TEXT NOT NULL,
    app_version VARCHAR(32) NOT NULL DEFAULT '',
    contact VARCHAR(160) NOT NULL DEFAULT '',
    status ENUM('open', 'planned', 'in_progress', 'done') NOT NULL DEFAULT 'open',
    upvotes INT UNSIGNED NOT NULL DEFAULT 1,
    admin_reply TEXT NULL,
    admin_reply_at TIMESTAMP NULL DEFAULT NULL,
    is_hidden TINYINT(1) NOT NULL DEFAULT 0,
    client_ip_hash CHAR(64) NOT NULL DEFAULT '',
    user_agent VARCHAR(255) NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_created_at (created_at, id),
    KEY idx_hidden_created (is_hidden, created_at, id),
    KEY idx_platform_kind (platform, kind),
    KEY idx_upvotes (upvotes, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS feedback_upvotes (
    feedback_id BIGINT UNSIGNED NOT NULL,
    voter_hash CHAR(64) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (feedback_id, voter_hash),
    CONSTRAINT fk_feedback_upvotes_item
        FOREIGN KEY (feedback_id) REFERENCES feedback_items (id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS feedback_admin_config (
    config_key VARCHAR(64) NOT NULL,
    config_value VARCHAR(512) NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (config_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS download_clicks (
    event_id BINARY(16) NOT NULL,
    clicked_at BIGINT UNSIGNED NOT NULL COMMENT 'Server Unix seconds',
    platform ENUM('windows','macos') NOT NULL,
    app_version VARCHAR(32) CHARACTER SET ascii NOT NULL,
    PRIMARY KEY (event_id),
    KEY idx_click_time (clicked_at, platform, app_version),
    KEY idx_click_release (app_version, platform, clicked_at)
) ENGINE=InnoDB;
