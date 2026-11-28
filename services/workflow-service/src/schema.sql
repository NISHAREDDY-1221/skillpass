-- Workflow Service Tables
CREATE TABLE IF NOT EXISTS courses (
    code VARCHAR(64) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    min_attendance_pct INT DEFAULT 75,
    min_theory_marks INT DEFAULT 40,
    min_practical_marks INT DEFAULT 50,
    rule_version INT DEFAULT 1,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS batches (
    id VARCHAR(64) PRIMARY KEY,
    batch_code VARCHAR(100) UNIQUE NOT NULL,
    course_code VARCHAR(64) NOT NULL REFERENCES courses(code),
    center_id VARCHAR(64) NOT NULL,
    district_id VARCHAR(64) NOT NULL,
    status VARCHAR(50) DEFAULT 'DRAFT',
    rule_version INT DEFAULT 1,
    total_candidates INT DEFAULT 0,
    eligible_candidates INT DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS candidates (
    id VARCHAR(64) PRIMARY KEY,
    batch_id VARCHAR(64) NOT NULL REFERENCES batches(id),
    candidate_id VARCHAR(64) NOT NULL, -- stable government/Aadhaar/national ID
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL,
    phone VARCHAR(50) NOT NULL,
    attendance_pct INT NOT NULL,
    theory_marks INT NOT NULL,
    practical_marks INT NOT NULL,
    is_eligible BOOLEAN DEFAULT FALSE,
    eligibility_reason TEXT,
    rule_version INT DEFAULT 1,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(batch_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS workflow_approvals (
    id VARCHAR(64) PRIMARY KEY,
    batch_id VARCHAR(64) NOT NULL REFERENCES batches(id),
    stage VARCHAR(50) NOT NULL, -- DISTRICT_1, DISTRICT_2, QUALITY_REVIEW, STATE_APPROVAL
    officer_id VARCHAR(64) NOT NULL,
    officer_name VARCHAR(255) NOT NULL,
    officer_role VARCHAR(50) NOT NULL,
    decision VARCHAR(50) NOT NULL, -- APPROVED, REJECTED, RETURNED
    comments TEXT,
    rule_version INT DEFAULT 1,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(batch_id, stage) -- Enforce single transition per stage
);

CREATE TABLE IF NOT EXISTS delegations (
    id VARCHAR(64) PRIMARY KEY,
    delegator_id VARCHAR(64) NOT NULL,
    delegatee_id VARCHAR(64) NOT NULL,
    role VARCHAR(50) NOT NULL,
    district_id VARCHAR(64),
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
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
CREATE INDEX IF NOT EXISTS idx_outbox_status ON transactional_outbox(status);
