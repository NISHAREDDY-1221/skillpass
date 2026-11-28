export interface EventEnvelope<T = unknown> {
  eventId: string;
  eventType: string;
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: string;
  correlationId: string;
  causationId?: string;
  payload: T;
}

export function createEventEnvelope<T>(params: {
  eventType: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  causationId?: string;
  payload: T;
  eventId?: string;
  occurredAt?: string;
}): EventEnvelope<T> {
  return {
    eventId: params.eventId || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2)),
    eventType: params.eventType,
    aggregateId: params.aggregateId,
    aggregateVersion: params.aggregateVersion,
    occurredAt: params.occurredAt || new Date().toISOString(),
    correlationId: params.correlationId,
    causationId: params.causationId,
    payload: params.payload,
  };
}

export enum SkillPassEvents {
  CANDIDATE_ENROLLED = 'skillpass.candidate.enrolled.v1',
  WORKFLOW_INITIATED = 'skillpass.workflow.initiated.v1',
  DISTRICT_APPROVED_STAGE1 = 'skillpass.workflow.district1.approved.v1',
  DISTRICT_APPROVED_STAGE2 = 'skillpass.workflow.district2.approved.v1',
  QUALITY_REVIEW_COMPLETED = 'skillpass.workflow.quality.completed.v1',
  STATE_APPROVED = 'skillpass.workflow.state.approved.v1',
  CERTIFICATE_GENERATED = 'skillpass.certificate.generated.v1',
  CERTIFICATE_REVOKED = 'skillpass.certificate.revoked.v1',
  NOTIFICATION_REQUESTED = 'skillpass.notification.requested.v1',
  NOTIFICATION_SENT = 'skillpass.notification.sent.v1',
  VERIFICATION_ATTEMPTED = 'skillpass.verification.attempted.v1'
}

export interface CandidateEnrolledPayload {
  candidateId: string;
  centerId: string;
  courseCode: string;
  batchId: string;
  candidateName: string;
  email: string;
  phone: string;
}

export interface WorkflowInitiatedPayload {
  workflowId: string;
  candidateId: string;
  centerId: string;
  courseCode: string;
  currentStage: string;
}

export interface CertificateGeneratedPayload {
  certificateId: string;
  candidateId: string;
  workflowId: string;
  certificateNumber: string;
  qrCodeUrl: string;
  pdfUrl: string;
  issuedAt: string;
}

export interface NotificationRequestedPayload {
  notificationId: string;
  recipient: string;
  channel: 'SMS' | 'WHATSAPP' | 'EMAIL';
  templateId: string;
  variables: Record<string, string>;
}
