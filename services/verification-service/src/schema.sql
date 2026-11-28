-- Verification Service Read Model
CREATE TABLE IF NOT EXISTS processed_events (
    event_id VARCHAR(64) PRIMARY KEY,
    event_type VARCHAR(100) NOT NULL,
    processed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS verification_read_model (
    certificate_number VARCHAR(100) PRIMARY KEY,
    candidate_id VARCHAR(64) NOT NULL,
    masked_name VARCHAR(255) NOT NULL,
    course_code VARCHAR(64) NOT NULL,
    status VARCHAR(50) NOT NULL, -- VALID, REVOKED, REPLACED
    version INT DEFAULT 1,
    replacement_number VARCHAR(100),
    revocation_reason TEXT,
    issued_at TIMESTAMP WITH TIME ZONE NOT NULL,
    verified_count INT DEFAULT 0,
    last_verified_at TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_verif_status ON verification_read_model(status);

CREATE TABLE IF NOT EXISTS verification_audit_logs (
    id VARCHAR(64) PRIMARY KEY,
    certificate_number VARCHAR(100) NOT NULL,
    source VARCHAR(50) DEFAULT 'PUBLIC',
    queried_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
