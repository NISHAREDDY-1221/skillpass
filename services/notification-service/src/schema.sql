-- Notification Service Tables
CREATE TABLE IF NOT EXISTS notification_jobs (
    id VARCHAR(64) PRIMARY KEY,
    idempotency_key VARCHAR(100) UNIQUE NOT NULL,
    recipient VARCHAR(100) NOT NULL,
    candidate_name VARCHAR(255) NOT NULL,
    certificate_number VARCHAR(100) NOT NULL,
    channel VARCHAR(50) DEFAULT 'WHATSAPP', -- WHATSAPP, SMS_FALLBACK
    status VARCHAR(50) DEFAULT 'PENDING', -- PENDING, SENT, FAILED, RETRYING
    retry_count INT DEFAULT 0,
    provider_ref VARCHAR(100),
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notify_status ON notification_jobs(status);
