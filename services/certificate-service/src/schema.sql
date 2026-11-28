-- Certificate Service Tables
CREATE TABLE IF NOT EXISTS certificates (
    id VARCHAR(64) PRIMARY KEY,
    certificate_number VARCHAR(100) UNIQUE NOT NULL,
    candidate_id VARCHAR(64) NOT NULL,
    candidate_name VARCHAR(255) NOT NULL,
    course_code VARCHAR(64) NOT NULL,
    batch_id VARCHAR(64) NOT NULL,
    status VARCHAR(50) DEFAULT 'ACTIVE', -- ACTIVE, REVOKED, REPLACED
    version INT DEFAULT 1,
    storage_path VARCHAR(500) NOT NULL,
    qr_data TEXT NOT NULL,
    revocation_reason TEXT,
    revoked_at TIMESTAMP WITH TIME ZONE,
    superseded_by VARCHAR(64),
    issued_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(candidate_id, course_code, version)
);
CREATE INDEX IF NOT EXISTS idx_certs_candidate ON certificates(candidate_id);
CREATE INDEX IF NOT EXISTS idx_certs_number ON certificates(certificate_number);

CREATE TABLE IF NOT EXISTS issuance_jobs (
    id VARCHAR(64) PRIMARY KEY,
    batch_id VARCHAR(64) NOT NULL,
    candidate_id VARCHAR(64) NOT NULL,
    status VARCHAR(50) DEFAULT 'PENDING', -- PENDING, COMPLETED, FAILED
    retry_count INT DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(batch_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS correction_requests (
    id VARCHAR(64) PRIMARY KEY,
    certificate_number VARCHAR(100) NOT NULL REFERENCES certificates(certificate_number),
    requested_name VARCHAR(255) NOT NULL,
    reason TEXT NOT NULL,
    status VARCHAR(50) DEFAULT 'PENDING', -- PENDING, APPROVED, REJECTED
    approved_by VARCHAR(64),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS transactional_outbox (
    id VARCHAR(64) PRIMARY KEY,
    event_id VARCHAR(64) UNIQUE NOT NULL,
    event_type VARCHAR(100) NOT NULL,
    routing_key VARCHAR(100) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(20) DEFAULT 'PENDING',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    published_at TIMESTAMP WITH TIME ZONE
);
