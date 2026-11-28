import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app as identityApp } from './services/identity-service/src/index';
import { app as workflowApp } from './services/workflow-service/src/index';
import { app as certApp } from './services/certificate-service/src/index';
import { app as notifyApp } from './services/notification-service/src/index';
import { app as verifyApp } from './services/verification-service/src/index';
import { app as partnerApp } from './services/partner-service/src/index';
import { createEventEnvelope, SkillPassEvents } from './packages/contracts/src/index';
import { signToken, verifyToken } from './packages/auth/src/index';

describe('SkillPass Phase 1 Verification Suite', () => {
  const services = [
    { name: 'identity-service', app: identityApp },
    { name: 'workflow-service', app: workflowApp },
    { name: 'certificate-service', app: certApp },
    { name: 'notification-service', app: notifyApp },
    { name: 'verification-service', app: verifyApp },
    { name: 'partner-service', app: partnerApp },
  ];

  for (const { name, app } of services) {
    describe(`${name} Health & Readiness`, () => {
      it('should return UP on /health without requiring external dependencies', async () => {
        const res = await request(app).get('/health');
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('UP');
        expect(res.body.service).toBe(name);
        expect(res.body.timestamp).toBeDefined();
        expect(res.headers['x-correlation-id']).toBeDefined();
      });

      it('should respond to /ready with dependencies status structure', async () => {
        const res = await request(app).get('/ready');
        // If local DB/Redis/RMQ are offline, it should gracefully return 503 NOT_READY with details
        expect([200, 503]).toContain(res.status);
        expect(res.body.service).toBe(name);
        expect(res.body.checks).toHaveProperty('database');
        expect(res.body.checks).toHaveProperty('redis');
        expect(res.body.checks).toHaveProperty('messaging');
      });
    });
  }

  describe('Shared Contracts & Messaging Envelopes', () => {
    it('should create valid versioned event envelopes with required distributed tracing fields', () => {
      const envelope = createEventEnvelope({
        eventType: SkillPassEvents.CERTIFICATE_GENERATED,
        aggregateId: 'CERT-12345',
        aggregateVersion: 1,
        correlationId: 'corr-xyz-987',
        causationId: 'cause-abc-543',
        payload: {
          certificateId: 'c1',
          candidateId: 'u1',
          workflowId: 'w1',
          certificateNumber: 'CERT-12345',
          qrCodeUrl: 'https://example.com/qr',
          pdfUrl: 'https://example.com/pdf',
          issuedAt: new Date().toISOString(),
        },
      });

      expect(envelope.eventId).toBeDefined();
      expect(envelope.eventType).toBe('skillpass.certificate.generated.v1');
      expect(envelope.aggregateId).toBe('CERT-12345');
      expect(envelope.aggregateVersion).toBe(1);
      expect(envelope.correlationId).toBe('corr-xyz-987');
      expect(envelope.causationId).toBe('cause-abc-543');
      expect(envelope.payload.certificateNumber).toBe('CERT-12345');
    });
  });

  describe('Shared Authentication & RBAC Tokens', () => {
    it('should issue and verify JWT tokens containing user role and tenant metadata', () => {
      const token = signToken({
        userId: 'officer-1',
        email: 'officer@district.gov.in',
        role: 'DISTRICT_OFFICER',
        districtId: 'DIST-001',
      });

      expect(typeof token).toBe('string');
      const decoded = verifyToken(token);
      expect(decoded.userId).toBe('officer-1');
      expect(decoded.role).toBe('DISTRICT_OFFICER');
      expect(decoded.districtId).toBe('DIST-001');
    });
  });
});
