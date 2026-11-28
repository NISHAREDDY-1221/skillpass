-- Database initialization script for SkillPass microservices
-- Each service gets its own isolated database, schema, and dedicated credentials

-- 1. Identity Service DB
CREATE USER identity_user WITH PASSWORD 'identity_pass_2026';
CREATE DATABASE identity_db OWNER identity_user;
GRANT ALL PRIVILEGES ON DATABASE identity_db TO identity_user;

-- 2. Workflow Service DB
CREATE USER workflow_user WITH PASSWORD 'workflow_pass_2026';
CREATE DATABASE workflow_db OWNER workflow_user;
GRANT ALL PRIVILEGES ON DATABASE workflow_db TO workflow_user;

-- 3. Certificate Service DB
CREATE USER certificate_user WITH PASSWORD 'certificate_pass_2026';
CREATE DATABASE certificate_db OWNER certificate_user;
GRANT ALL PRIVILEGES ON DATABASE certificate_db TO certificate_user;

-- 4. Notification Service DB
CREATE USER notification_user WITH PASSWORD 'notification_pass_2026';
CREATE DATABASE notification_db OWNER notification_user;
GRANT ALL PRIVILEGES ON DATABASE notification_db TO notification_user;

-- 5. Verification Service DB
CREATE USER verification_user WITH PASSWORD 'verification_pass_2026';
CREATE DATABASE verification_db OWNER verification_user;
GRANT ALL PRIVILEGES ON DATABASE verification_db TO verification_user;

-- 6. Partner Service DB
CREATE USER partner_user WITH PASSWORD 'partner_pass_2026';
CREATE DATABASE partner_db OWNER partner_user;
GRANT ALL PRIVILEGES ON DATABASE partner_db TO partner_user;
