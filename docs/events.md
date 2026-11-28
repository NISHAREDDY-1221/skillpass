# Event Contracts and Messaging Architecture

SkillPass uses an asynchronous event-driven architecture powered by RabbitMQ for inter-service communication and decoupling.

## Standardized Event Envelope

Every domain event must be wrapped inside a versioned envelope conforming to the `@skillpass/contracts` schema:

```json
{
  "eventId": "a7b3c4d5-8e9f-4b1a-b3c4-1234567890ab",
  "eventType": "skillpass.certificate.generated.v1",
  "aggregateId": "CERT-2026-0001",
  "aggregateVersion": 1,
  "occurredAt": "2026-11-28T05:30:00.000Z",
  "correlationId": "req-123e4567-e89b-12d3-a456-426614174000",
  "causationId": "evt-098f6bcd-4621-3373-8ade-4e832627b4f6",
  "payload": {
    "certificateId": "cert-uuid-1",
    "candidateId": "cand-uuid-1",
    "workflowId": "wf-uuid-1",
    "certificateNumber": "CERT-2026-0001",
    "qrCodeUrl": "https://storage.skillpass.gov.in/certs/qr/CERT-2026-0001.png",
    "pdfUrl": "https://storage.skillpass.gov.in/certs/pdf/CERT-2026-0001.pdf",
    "issuedAt": "2026-11-28T05:30:00.000Z"
  }
}
```

## Reliability Guarantees
- **Publisher Confirms**: Publishers await RabbitMQ broker acknowledgment before considering the event published.
- **Dead-Letter Exchange (DLX)**: If a subscriber fails to process an event, the message is NACKed without requeue and routed to `{queue}.dlq` to prevent poison message loops.
- **Manual Acknowledgment**: Messages are acknowledged (`ack`) strictly after successful processing.
