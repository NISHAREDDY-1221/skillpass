# SkillPass Setup & Verification Guide

This guide walks through starting and testing SkillPass from scratch.

---

## 1. Quick Start

### Start Infrastructure (PostgreSQL, Redis, RabbitMQ)
```powershell
docker-compose up -d postgres redis rabbitmq
```

Verify containers are healthy:
```powershell
docker-compose ps
```

---

## 2. Seed Accounts & Run End-to-End Test Suite

Run the automated integration test script:
```powershell
node tests\verify-e2e.mjs
```

### Verified Test Output:
```
=== STARTING SKILLPASS END-TO-END VERIFICATION ===

[TEST 1] Verifying Identity Service demo accounts...
Found 6 seeded users in identity_db.
✔ Test 1 Passed: Identity RBAC users verified.

[TEST 2] Verifying Course Rules in Workflow Service...
Course: Solar Energy Systems Technician, Rule Version: v1, Min Attendance: 75%
✔ Test 2 Passed: Immutable course rules verified.

[TEST 3] Creating Batch and Testing Eligibility Evaluation...
✔ Test 3 Passed: Batch and candidates evaluated against immutable rules.

[TEST 4] Testing Dual-Officer District Approvals...
✔ Test 4 Passed: Dual-officer district validation confirmed.

[TEST 5] Testing State Approval and Transactional Outbox...
✔ Test 5 Passed: Final state approval committed to transactional outbox.

[TEST 6] Testing Idempotent Certificate Issuance & PDF Generation...
Certificate CERT-2026-SOLA-CANDPASS01 created with PDF stored at: ...\storage\certificates\CERT-2026-SOLA-CANDPASS01.pdf
✔ Test 6 Passed: Certificate generated and stored in private volume.

[TEST 7] Projecting to Verification Read Model & Privacy Masking...
Public Verification Query: CERT-2026-SOLA-CANDPASS01 -> VALID (A***d K***r)
✔ Test 7 Passed: Verification read-model operates decoupled with privacy masking.

[TEST 8] Testing Partner Bulk Verification...
Bulk lookups matched 1 of 2 requested items.
✔ Test 8 Passed: Partner bulk query executed in single round-trip.

====================================================
🎉 ALL 8 CORE END-TO-END PIPELINE CHECKS PASSED SUCCESSFULLY!
====================================================
```

---

## 3. Demo Credentials

| Role | Name | Email | Password | Scope |
| :--- | :--- | :--- | :--- | :--- |
| **Training Center** | South Delhi Center | `center@skillpass.gov.in` | `password123` | Center: `CENTER_DL_001` |
| **District Officer 1**| Officer Rajesh Kumar | `district1@skillpass.gov.in` | `password123` | District: `DIST_DELHI_SOUTH` |
| **District Officer 2**| Officer Priya Sharma | `district2@skillpass.gov.in` | `password123` | District: `DIST_DELHI_SOUTH` |
| **Quality Reviewer** | Dr. Anita Roy | `quality@skillpass.gov.in` | `password123` | District: `DIST_DELHI_SOUTH` |
| **State Officer** | Director Amit Verma | `state@skillpass.gov.in` | `password123` | State Authority |
| **Candidate** | Rahul Sharma | `rahul.sharma@example.com` | `password123` | National ID |
| **Partner API Key** | Recruitment Corp | N/A (Header: `x-api-key`) | `pk_live_skillpass_partner_corp_999` | 1,000 lookups/min |

---

## 4. Resilience Test: Verification While Workflow Service is Down

1. Verify an existing certificate:
   `GET http://localhost:4005/api/verify/CERT-2026-SOLA-CANDPASS01`
2. Stop `workflow-service`:
   `docker stop skillpass-workflow-service`
3. Re-query verification endpoint:
   `GET http://localhost:4005/api/verify/CERT-2026-SOLA-CANDPASS01`
   *Result*: Verification succeeds with status `VALID` and privacy-masked candidate name.
4. Restart `workflow-service`:
   `docker start skillpass-workflow-service`
