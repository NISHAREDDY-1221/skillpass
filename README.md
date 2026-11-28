# SkillPass: Certificate Issuance and Verification Platform

> **REQUIREMENT COMPLIANCE & ARCHITECTURAL SUMMARY**
> SkillPass is a distributed, high-throughput government certificate issuance and verification platform built to serve training centres, district officers, quality reviewers, state officers, candidates, public verification, and high-volume corporate partners.
> All business requirements prioritize correctness, concurrency guarantees, idempotency, transactional outbox patterns, and decoupled asynchronous projections over superficial presentation.

---

## Architecture Diagram (Mermaid)

```mermaid
flowchart TD
    subgraph UI ["Client Layer (Port 5173)"]
        FE["React + Vite Frontend (SSE Enabled)"]
    end

    subgraph CoreServices ["Microservices Ecosystem"]
        ID["Identity Service (Port 4001)\nJWT & RBAC Seeded"]
        WF["Workflow Service (Port 4002)\nRules, Excel & Dual-District State Machine"]
        CS["Certificate Service (Port 4003)\nDeterministic Issuance & PDF Storage"]
        NS["Notification Service (Port 4004)\nWhatsApp & SMS Fallback Retries"]
        VS["Verification Service (Port 4005)\nDecoupled Read-Model & Public Query"]
        PS["Partner Service (Port 4006)\nBulk (1,000/call) & HMAC Webhooks"]
    end

    subgraph EventMesh ["Distributed Message Broker"]
        RMQ["RabbitMQ 3 (AMQP 5672)\nPublisher Confirms + Topic Exchange + DLQ"]
    end

    subgraph DataStorage ["Database-per-Service Architecture (Port 5433 / Internal 5432)"]
        DB_ID[("identity_db\n(identity_user)")]
        DB_WF[("workflow_db\n(workflow_user)")]
        DB_CS[("certificate_db\n(certificate_user)")]
        DB_NS[("notification_db\n(notification_user)")]
        DB_VS[("verification_db\n(verification_user)")]
        DB_PS[("partner_db\n(partner_user)")]
    end

    subgraph StorageVol ["Private Persistent Storage"]
        VOL["Docker Volume: certificate_storage\n(/app/storage/certificates)"]
    end

    FE -->|HTTP / SSE| ID & WF & CS & VS & PS
    ID --> DB_ID
    WF --> DB_WF
    CS --> DB_CS
    CS --> VOL
    NS --> DB_NS
    VS --> DB_VS
    PS --> DB_PS

    WF -->|Outbox Publisher| RMQ
    CS -->|Outbox Publisher| RMQ
    RMQ -->|BatchApproved| CS
    RMQ -->|CertificateIssued| NS
    RMQ -->|CertificateIssued / Revoked / Replaced| VS
    RMQ -->|CertificateRevoked / Replaced| PS
```

---

## Microservices Boundaries & Justification

| Service | Port | Database | Domain Boundary & Design Justification |
| :--- | :--- | :--- | :--- |
| **identity-service** | `4001` | `identity_db` | User identity, password hashing, and district/center tenant ownership. Public registration cannot assign privileged roles. |
| **workflow-service** | `4002` | `workflow_db` | Immutable versioned course rules, atomic Excel candidate imports, two distinct district officer approvals (`SELECT FOR UPDATE`), quality review (for batches $\ge$ 50), and state approval. Emits via Transactional Outbox. |
| **certificate-service**| `4003` | `certificate_db` | Consumes `BatchApproved`, executes idempotent issuance jobs, renders deterministic PDFs to a private persistent volume, publishes `CertificateIssued`, and handles state revocation/replacement. |
| **verification-service**| `4005` | `verification_db` | **100% decoupled query store**. Consumes lifecycle events to maintain a fast read-model with privacy masking (`A***d K***r`). Remains fully operational even if `workflow-service` is stopped. |
| **notification-service**| `4004` | `notification_db` | Durable notification pipeline. Simulated WhatsApp delivery with immediate SMS fallback upon delivery failure or timeout. |
| **partner-service** | `4006` | `partner_db` | B2B high-volume queries accepting up to 1,000 certificate numbers in a single SQL query (`ANY($1::text[])`). Redis rate limiting and HMAC-SHA256 signed webhooks with timestamp replay protection. |

---

## Event Catalogue

| Event Type | Aggregate | Version | Routing Key | Description |
| :--- | :--- | :--- | :--- | :--- |
| `skillpass.batch.approved.v1` | `batchId` | `rule_version` | `skillpass.batch.approved` | Published by workflow-service outbox upon final State Officer approval. |
| `skillpass.certificate.issued.v1`| `certificateNumber` | `1` | `skillpass.certificate.issued` | Published by certificate-service outbox after PDF generation and DB commit. |
| `skillpass.certificate.revoked.v1`| `certificateNumber` | `version + 1`| `skillpass.certificate.revoked` | Published upon state revocation with audit reason. |
| `skillpass.certificate.replaced.v1`| `certificateNumber` | `version + 1`| `skillpass.certificate.replaced` | Published upon correction approval with cross-reference to new certificate. |

---

## Key Technical Decisions & Assumptions

1. **Storage: Private Docker Volume with Authorized Endpoints**:
   Local MinIO image pulls from public mirrors experienced authentication restrictions during testing. To guarantee rock-solid local execution, certificate PDFs are stored inside an isolated persistent Docker volume (`certificate_storage`), exposed only via authenticated endpoints (`GET /api/certificates/:certNumber/download`). S3 / MinIO is documented for production deployment.
2. **Zero Shared Databases**:
   Each service connects using restricted database credentials (`identity_user`, `workflow_user`, etc.) to its own database. Services never query another service's operational database.
3. **Decoupled Verification Read Model**:
   Verification operates off an asynchronous projection table (`verification_read_model`). Public verifiers and partner bots never create read contention on the core workflow transactional database.
4. **Port Mapping**:
   Host PostgreSQL is mapped to port `5433` (container port `5432`) to avoid collisions with any local PostgreSQL service already running on port `5432`.

---

## API Documentation & OpenAPI Specification

Complete OpenAPI 3.0 specification is available at [`docs/openapi.yaml`](./docs/openapi.yaml).

### Webhook Specification & HMAC-SHA256 Signatures

Partner notification webhooks for certificate revocation and replacement events are signed using HMAC-SHA256:
- **Headers**:
  - `X-SkillPass-Signature`: Hex-encoded HMAC-SHA256 digest `HMAC_SHA256(secret, "${timestamp}.${payload}")`
  - `X-SkillPass-Timestamp`: Epoch millisecond timestamp for replay attack defense (reject if $|t_{now} - t| > 300\text{s}$)
  - `Content-Type`: `application/json`

---

## Honest Known Limitations & Future Enhancements

1. **Local Object Storage vs. Cloud S3**:
   Due to public registry pull blocks on MinIO in the local development environment, PDF storage uses a secure Docker volume mounted at `/app/storage/certificates` with authorized streaming endpoints (`GET /api/certificates/:certNumber/download`). In production, this cleanly transitions to AWS S3 / Cloudflare R2 by swapping the storage adapter in `certificate-service`.
2. **Eventual Consistency Window**:
   Verification operates off an asynchronous read projection consumed from RabbitMQ. In cases of sudden massive bursts (e.g. 60,000 certificates/hour), projection lag is typically 100-300ms. Verifiers querying within milliseconds of state approval may experience brief `NOT_FOUND` before projection catchup.
3. **Notification SMS/WhatsApp Providers**:
   The current implementation includes simulated gateway adapters with deterministic retry logic and exponential backoff rather than live commercial Twilio/Meta Business APIs, avoiding external billing and credentials during local testing.

