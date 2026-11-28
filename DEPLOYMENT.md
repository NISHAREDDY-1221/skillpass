# SkillPass High-Scale Production Deployment Architecture

This document outlines the production architecture designed to satisfy the target service level objectives:
- **200,000 Registered Users**
- **20,000 Daily Active Users (DAU)**
- **60,000 Certificates Issued per Hour (Peak)**
- **2,000,000 Daily Verification Queries**

---

## 1. High-Scale Deployment Architecture

```
                                    +-----------------------+
                                    | AWS CloudFront / CDN  |
                                    +-----------+-----------+
                                                |
                               +----------------+----------------+
                               |                                 |
                     (Public Verification & Static)        (State / Center APIs)
                               |                                 |
                    +----------v----------+           +----------v----------+
                    |  AWS ALB (Public)   |           |  AWS ALB (Internal) |
                    +----------+----------+           +----------+----------+
                               |                                 |
              +----------------+----------------+                |
              |                                 |                |
    +---------v-----------+           +---------v-----------+    |
    | Verification Service|           |   Partner Service   |    |
    |   (EKS 12 Replicas) |           |   (EKS 6 Replicas)  |    |
    +---------+-----------+           +---------+-----------+    |
              |                                 |                |
+-------------+-------------+                   |                |
| Verification Read Replicas|                   |                |
| (Aurora PG: 3 Read Nodes) |                   |                |
+---------------------------+                   |                |
                                                |                |
        +---------------------------------------+----------------+
        |
+-------v-------------------------------------------------------------------+
| Core Transactional Services (EKS)                                         |
| - Identity Service (3 pods)                                               |
| - Workflow Service (8 pods with HPA on CPU & Queue depth)                 |
| - Certificate Service Workers (12 consumer workers for PDF rendering)     |
| - Notification Service (6 consumer workers)                               |
+------------------------------------+--------------------------------------+
                                     |
+------------------------------------v--------------------------------------+
| Event Broker: Amazon MQ (RabbitMQ Cluster) or Managed Kafka Bus          |
| - High-availability quorum queues with publisher confirms and DLQs        |
+------------------------------------+--------------------------------------+
                                     |
+------------------------------------v--------------------------------------+
| Object Storage: AWS S3 + VPC Endpoint                                     |
| - S3 Bucket: skillpass-certificates-prod (KMS CMK encrypted)              |
| - Lifecycle: 90 days Standard -> S3 Glacier Instant Retrieval             |
+---------------------------------------------------------------------------+
```

---

## 2. Capacity & Throughput Sizing Calculations

### A. Certificate Issuance (60,000 / hour = ~17 certificates / second sustained, 50/s peak)
- Node.js PDF generation takes ~150ms per PDF on 1 vCPU.
- At 50 certificates/second peak: requires $50 \times 0.15 = 7.5$ vCPUs dedicated to PDF rendering.
- Certificate Service deployment: 12 pods (each 1 vCPU, 1 GB RAM) handles peak load with 60% headroom.
- Transactional Outbox workers poll in micro-batches (20 items/batch with `SKIP LOCKED`) to prevent lock contention.

### B. Public & Partner Verification (2,000,000 / day = ~23 QPS sustained, 300 QPS peak)
- Verification read-model queries are indexed primary key lookups (`certificate_number`).
- Aurora PostgreSQL Read Replica handles > 5,000 QPS of simple index queries.
- Redis caching for top 50,000 verified certificates with 15-minute TTL absorbs 80% of repeat partner queries.
- Partner API accepts batches of 1,000 items in a single SQL query (`WHERE certificate_number = ANY($1)`), reducing database round-trips by $1,000\times$.

---

## 3. Failure Handling & Backlog Recovery

1. **Broker Partition or Outage**:
   - Outbox table retains all generated events with `status = PENDING`.
   - When RabbitMQ reconnects, outbox workers drain the backlog with publisher confirms.
2. **Notification / SMS Gateway Outage**:
   - WhatsApp failures immediately trigger SMS fallback.
   - If both providers fail, jobs enter exponential backoff (`delay = 2^retry * 10s`, max 5 retries).
   - Ambiguous HTTP 504 timeouts are reconciled using `idempotency_key` before redelivery.
3. **Poison Message Isolation**:
   - Any event that throws unhandled processing errors is rejected without requeue (`nack(false, false)`) directly into RabbitMQ Dead Letter Queues (`*.dlq`) for inspection without blocking pipeline throughput.

---

## 4. Rough Monthly Cost Estimates (AWS us-east-1)

| Component | Specification | Estimated Cost / Month |
| :--- | :--- | :--- |
| **EKS Cluster** | Control plane + 8x `c6i.xlarge` managed nodes (Spot/On-Demand mix) | \$950 |
| **Aurora PostgreSQL** | 1 Primary (`db.r6g.xlarge`) + 2 Read Replicas (`db.r6g.large`) | \$780 |
| **Amazon MQ (RabbitMQ)**| 3-node multi-AZ cluster (`mq.m5.large`) | \$340 |
| **ElastiCache Redis** | 2-node cluster (`cache.m6g.large`) | \$140 |
| **S3 Storage & Data Out** | ~500 GB certificates/month + S3 Glacier transition | \$65 |
| **CloudFront & Networking**| Data transfer out & DNS Route 53 | \$120 |
| **Total Estimated Cost** | | **~$2,395 / month** |
