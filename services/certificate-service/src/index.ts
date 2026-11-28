import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import Redis from 'ioredis';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createLogger } from '@skillpass/logger';
import { MessageBroker } from '@skillpass/messaging';
import { verifyToken, UserRole } from '@skillpass/auth';
import { createEventEnvelope, EventEnvelope } from '@skillpass/contracts';

dotenv.config();

const app = express();
const port = process.env.PORT || 4003;
const serviceName = 'certificate-service';
const logger = createLogger({ serviceName });

app.use(cors());
app.use(express.json());

// Persistent private certificate volume storage
const storageDir = process.env.STORAGE_DIR || path.join(process.cwd(), 'storage', 'certificates');
if (!fs.existsSync(storageDir)) {
  fs.mkdirSync(storageDir, { recursive: true });
}

// Request logging & correlation tracking
app.use((req: Request, res: Response, next: NextFunction) => {
  const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
  req.headers['x-correlation-id'] = correlationId;
  res.setHeader('x-correlation-id', correlationId);

  const start = Date.now();
  res.on('finish', () => {
    logger.info({
      method: req.method,
      url: req.url,
      statusCode: res.statusCode,
      durationMs: Date.now() - start,
      correlationId,
    }, 'Handled HTTP Request');
  });
  next();
});

const dbUrl = process.env.CERTIFICATE_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://certificate_user:certificate_pass_2026@localhost:5433/certificate_db';
const pgPool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisClient = new Redis({ host: redisHost, port: redisPort, lazyConnect: true, retryStrategy: () => 1000 });

const rmqUrl = process.env.RABBITMQ_URL || 'amqp://skillpass_user:skillpass_rmq_pass_2026@localhost:5672';
const broker = new MessageBroker({ url: rmqUrl, serviceName });

// Auth Middleware
function authenticate(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or malformed Authorization header' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const payload = verifyToken(token);
    (req as any).user = payload;
    next();
  } catch (err: any) {
    return res.status(401).json({ error: 'Invalid or expired token', details: err.message });
  }
}

function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user;
    if (!user || !allowedRoles.includes(user.role)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges' });
    }
    next();
  };
}

// Generate Certificate PDF buffer
function generateCertificatePdfBuffer(cert: {
  certificateNumber: string;
  candidateName: string;
  courseCode: string;
  issuedAt: string;
  qrPayload: string;
}): Buffer {
  const content = `%PDF-1.4
1 0 obj << /Title (SkillPass Government Training Certificate) /Author (National Skill Development Mission) >> endobj
2 0 obj << /Type /Catalog /Pages 3 0 R >> endobj
3 0 obj << /Type /Pages /Kids [4 0 R] /Count 1 >> endobj
4 0 obj << /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 6 0 R >> >> >> endobj
6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 420 >> stream
BT
/F1 24 Tf
50 720 Td
(GOVERNMENT OF INDIA - SKILLPASS CERTIFICATE) Tj
/F1 14 Tf
0 -40 Td
(Certificate Number: ${cert.certificateNumber}) Tj
0 -30 Td
(This certifies that ${cert.candidateName}) Tj
0 -25 Td
(Has successfully completed the prescribed training course: ${cert.courseCode}) Tj
0 -25 Td
(Issue Date: ${cert.issuedAt}) Tj
0 -35 Td
(Verification QR Payload: ${cert.qrPayload}) Tj
0 -40 Td
(Digitally Authenticated by State Skill Mission Authority) Tj
ET
endstream
endobj
xref
0 7
0000000000 65535 f
0000000009 00000 n
0000000105 00000 n
0000000155 00000 n
0000000214 00000 n
0000000385 00000 n
0000000325 00000 n
trailer << /Size 7 /Root 2 0 R /Info 1 0 R >>
startxref
860
%%EOF`;
  return Buffer.from(content, 'utf-8');
}

// Transactional Outbox Worker
async function flushTransactionalOutbox() {
  const client = await pgPool.connect();
  try {
    const res = await client.query(
      `SELECT * FROM transactional_outbox WHERE status = 'PENDING' ORDER BY created_at ASC LIMIT 20 FOR UPDATE SKIP LOCKED`
    );

    for (const row of res.rows) {
      try {
        await broker.publish(row.routing_key, row.payload);
        await client.query(
          `UPDATE transactional_outbox SET status = 'PUBLISHED', published_at = NOW() WHERE id = $1`,
          [row.id]
        );
        logger.info({ eventId: row.event_id, type: row.event_type }, 'Certificate Outbox event published');
      } catch (err) {
        logger.error({ err, eventId: row.event_id }, 'Failed to publish certificate outbox event');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error in certificate outbox flush');
  } finally {
    client.release();
  }
}

// Health checks
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({ status: 'UP', service: serviceName, timestamp: new Date().toISOString() });
});

app.get('/ready', async (req: Request, res: Response) => {
  const checks: Record<string, string> = { database: 'UNKNOWN', redis: 'UNKNOWN', messaging: 'UNKNOWN' };
  let allReady = true;

  try {
    const client = await pgPool.connect();
    await client.query('SELECT 1');
    client.release();
    checks.database = 'UP';
  } catch (err: any) {
    checks.database = `DOWN (${err.message})`;
    allReady = false;
  }

  try {
    if (redisClient.status !== 'ready' && redisClient.status !== 'connecting') await redisClient.connect();
    await redisClient.ping();
    checks.redis = 'UP';
  } catch (err: any) {
    checks.redis = `DOWN (${err.message})`;
    allReady = false;
  }

  try {
    checks.messaging = (await broker.isHealthy()) ? 'UP' : 'INITIALIZING';
    if (checks.messaging !== 'UP') allReady = false;
  } catch (err: any) {
    checks.messaging = `DOWN (${err.message})`;
    allReady = false;
  }

  res.status(allReady ? 200 : 503).json({ status: allReady ? 'READY' : 'NOT_READY', service: serviceName, checks });
});

// CORE CONSUMER: Consume BatchApproved events and generate certificates idempotently
export async function handleBatchApprovedEvent(event: EventEnvelope<any>) {
  const { batchId, courseCode, eligibleCandidates } = event.payload;
  logger.info({ batchId, count: eligibleCandidates?.length }, 'Handling BatchApproved event in Certificate Service');

  for (const candidate of eligibleCandidates) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');

      // 1. Idempotency Check via issuance_jobs table
      const jobInsert = await client.query(
        `INSERT INTO issuance_jobs (id, batch_id, candidate_id, status)
         VALUES ($1, $2, $3, 'PENDING')
         ON CONFLICT (batch_id, candidate_id) DO NOTHING
         RETURNING *`,
        ['job_' + crypto.randomUUID().substring(0, 12), batchId, candidate.candidateId]
      );

      // If job already exists and is COMPLETED, skip duplicate generation
      const existingJob = await client.query(
        `SELECT * FROM issuance_jobs WHERE batch_id = $1 AND candidate_id = $2`,
        [batchId, candidate.candidateId]
      );
      if (existingJob.rows.length > 0 && existingJob.rows[0].status === 'COMPLETED') {
        logger.info({ batchId, candidateId: candidate.candidateId }, 'Certificate already issued for this candidate/batch. Skipping redelivery.');
        await client.query('COMMIT');
        continue;
      }

      // 2. Generate Unique Deterministic Certificate Number
      const certNumber = `CERT-2026-${courseCode.substring(0, 4)}-${candidate.candidateId.substring(0, 8).toUpperCase()}`;
      const qrData = `https://skillpass.gov.in/verify/${certNumber}`;
      const fileName = `${certNumber}.pdf`;
      const filePath = path.join(storageDir, fileName);

      // 3. Render and save PDF to private volume
      const pdfBuffer = generateCertificatePdfBuffer({
        certificateNumber: certNumber,
        candidateName: candidate.candidateName,
        courseCode,
        issuedAt: new Date().toISOString(),
        qrPayload: qrData,
      });
      fs.writeFileSync(filePath, pdfBuffer);

      // 4. Save certificate in authoritative DB
      const certId = 'crt_' + crypto.randomUUID().substring(0, 12);
      await client.query(
        `INSERT INTO certificates (id, certificate_number, candidate_id, candidate_name, course_code, batch_id, status, storage_path, qr_data)
         VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, $8)
         ON CONFLICT (candidate_id, course_code, version) DO UPDATE SET updated_at = NOW()`,
        [certId, certNumber, candidate.candidateId, candidate.candidateName, courseCode, batchId, filePath, qrData]
      );

      // 5. Mark issuance job COMPLETED
      await client.query(
        `UPDATE issuance_jobs SET status = 'COMPLETED', updated_at = NOW() WHERE batch_id = $1 AND candidate_id = $2`,
        [batchId, candidate.candidateId]
      );

      // 6. Write CertificateIssued event to Transactional Outbox
      const issuedPayload = {
        certificateId: certId,
        certificateNumber: certNumber,
        candidateId: candidate.candidateId,
        candidateName: candidate.candidateName,
        email: candidate.email,
        phone: candidate.phone,
        courseCode,
        status: 'VALID',
        version: 1,
        issuedAt: new Date().toISOString(),
      };

      const envelope = createEventEnvelope({
        eventType: 'skillpass.certificate.issued.v1',
        aggregateId: certNumber,
        aggregateVersion: 1,
        correlationId: event.correlationId || crypto.randomUUID(),
        causationId: event.eventId,
        payload: issuedPayload,
      });

      await client.query(
        `INSERT INTO transactional_outbox (id, event_id, event_type, routing_key, payload, status)
         VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
        ['ob_' + crypto.randomUUID().substring(0, 12), envelope.eventId, envelope.eventType, 'skillpass.certificate.issued', JSON.stringify(envelope)]
      );

      await client.query('COMMIT');
      logger.info({ certNumber, candidate: candidate.candidateName }, 'Certificate generated & outbox committed');
    } catch (err: any) {
      await client.query('ROLLBACK');
      logger.error({ err, candidateId: candidate.candidateId }, 'Failed to issue certificate');
    } finally {
      client.release();
    }
  }

  setImmediate(flushTransactionalOutbox);
}

// SECURE DOWNLOAD ENDPOINT (Authorized, private volume access)
app.get('/api/certificates/:certNumber/download', authenticate, async (req: Request, res: Response) => {
  const { certNumber } = req.params;
  const user = (req as any).user;

  try {
    const certRes = await pgPool.query('SELECT * FROM certificates WHERE certificate_number = $1', [certNumber]);
    if (certRes.rows.length === 0) return res.status(404).json({ error: 'Certificate not found' });
    const cert = certRes.rows[0];

    // Ownership check: Candidate can only download their own; Officers/Admins can download any
    if (user.role === 'CANDIDATE' && cert.candidate_id !== user.userId) {
      return res.status(403).json({ error: 'Access denied: You can only download your own certificate' });
    }

    if (!fs.existsSync(cert.storage_path)) {
      return res.status(404).json({ error: 'PDF file missing on storage volume' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${cert.certificate_number}.pdf"`);
    fs.createReadStream(cert.storage_path).pipe(res);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// LIST CERTIFICATES (Role-filtered)
app.get('/api/certificates', authenticate, async (req: Request, res: Response) => {
  const user = (req as any).user;
  try {
    let query = 'SELECT * FROM certificates ORDER BY issued_at DESC LIMIT 100';
    let params: any[] = [];

    if (user.role === 'CANDIDATE') {
      query = 'SELECT * FROM certificates WHERE candidate_id = $1 ORDER BY issued_at DESC';
      params = [user.userId];
    }

    const result = await pgPool.query(query, params);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// REQUEST CORRECTION (Candidate action)
app.post('/api/certificates/:certNumber/correction', authenticate, requireRole('CANDIDATE', 'TRAINING_CENTER_ADMIN'), async (req: Request, res: Response) => {
  const { certNumber } = req.params;
  const { requestedName, reason } = req.body;

  if (!requestedName || !reason) {
    return res.status(400).json({ error: 'requestedName and reason required' });
  }

  try {
    const id = 'cor_' + crypto.randomUUID().substring(0, 12);
    await pgPool.query(
      `INSERT INTO correction_requests (id, certificate_number, requested_name, reason, status)
       VALUES ($1, $2, $3, $4, 'PENDING')`,
      [id, certNumber, requestedName, reason]
    );
    res.status(201).json({ message: 'Correction request submitted for State approval', id });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// STATE APPROVE CORRECTION (Atomic replacement and event emission)
app.post('/api/certificates/corrections/:id/approve', authenticate, requireRole('STATE_OFFICER'), async (req: Request, res: Response) => {
  const user = (req as any).user;
  const correctionId = req.params.id;

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    const corRes = await client.query('SELECT * FROM correction_requests WHERE id = $1 FOR UPDATE', [correctionId]);
    if (corRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Correction request not found' });
    }
    const cor = corRes.rows[0];

    const oldCertRes = await client.query('SELECT * FROM certificates WHERE certificate_number = $1 FOR UPDATE', [cor.certificate_number]);
    const oldCert = oldCertRes.rows[0];

    // Mark old certificate REPLACED
    const newCertNumber = `${oldCert.certificate_number}-R1`;
    await client.query(
      `UPDATE certificates
       SET status = 'REPLACED', superseded_by = $1, updated_at = NOW()
       WHERE id = $2`,
      [newCertNumber, oldCert.id]
    );

    // Create new replaced Certificate
    const newCertId = 'crt_' + crypto.randomUUID().substring(0, 12);
    const newFilePath = path.join(storageDir, `${newCertNumber}.pdf`);
    const newQr = `https://skillpass.gov.in/verify/${newCertNumber}`;

    const newPdfBuffer = generateCertificatePdfBuffer({
      certificateNumber: newCertNumber,
      candidateName: cor.requested_name,
      courseCode: oldCert.course_code,
      issuedAt: new Date().toISOString(),
      qrPayload: newQr,
    });
    fs.writeFileSync(newFilePath, newPdfBuffer);

    await client.query(
      `INSERT INTO certificates (id, certificate_number, candidate_id, candidate_name, course_code, batch_id, status, version, storage_path, qr_data)
       VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', 2, $7, $8)`,
      [newCertId, newCertNumber, oldCert.candidate_id, cor.requested_name, oldCert.course_code, oldCert.batch_id, newFilePath, newQr]
    );

    await client.query(
      `UPDATE correction_requests SET status = 'APPROVED', approved_by = $1, updated_at = NOW() WHERE id = $2`,
      [user.userId, correctionId]
    );

    // Publish CertificateReplaced event
    const replacedPayload = {
      oldCertificateNumber: oldCert.certificate_number,
      newCertificateNumber: newCertNumber,
      candidateId: oldCert.candidate_id,
      candidateName: cor.requested_name,
      courseCode: oldCert.course_code,
      replacedAt: new Date().toISOString(),
    };

    const envelope = createEventEnvelope({
      eventType: 'skillpass.certificate.replaced.v1',
      aggregateId: oldCert.certificate_number,
      aggregateVersion: 2,
      correlationId: crypto.randomUUID(),
      payload: replacedPayload,
    });

    await client.query(
      `INSERT INTO transactional_outbox (id, event_id, event_type, routing_key, payload, status)
       VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
      ['ob_' + crypto.randomUUID().substring(0, 12), envelope.eventId, envelope.eventType, 'skillpass.certificate.replaced', JSON.stringify(envelope)]
    );

    await client.query('COMMIT');
    setImmediate(flushTransactionalOutbox);

    res.json({ message: 'Correction approved and new certificate issued', oldNumber: oldCert.certificate_number, newNumber: newCertNumber });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// STATE REVOCATION ACTION
app.post('/api/certificates/:certNumber/revoke', authenticate, requireRole('STATE_OFFICER'), async (req: Request, res: Response) => {
  const { certNumber } = req.params;
  const { reason } = req.body;
  if (!reason) return res.status(400).json({ error: 'Revocation reason is required' });

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const certRes = await client.query('SELECT * FROM certificates WHERE certificate_number = $1 FOR UPDATE', [certNumber]);
    if (certRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Certificate not found' });
    }
    const cert = certRes.rows[0];

    await client.query(
      `UPDATE certificates SET status = 'REVOKED', revocation_reason = $1, revoked_at = NOW(), updated_at = NOW() WHERE id = $2`,
      [reason, cert.id]
    );

    const revokedPayload = {
      certificateNumber: cert.certificate_number,
      candidateId: cert.candidate_id,
      courseCode: cert.course_code,
      revocationReason: reason,
      revokedAt: new Date().toISOString(),
    };

    const envelope = createEventEnvelope({
      eventType: 'skillpass.certificate.revoked.v1',
      aggregateId: cert.certificate_number,
      aggregateVersion: cert.version + 1,
      correlationId: crypto.randomUUID(),
      payload: revokedPayload,
    });

    await client.query(
      `INSERT INTO transactional_outbox (id, event_id, event_type, routing_key, payload, status)
       VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
      ['ob_' + crypto.randomUUID().substring(0, 12), envelope.eventId, envelope.eventType, 'skillpass.certificate.revoked', JSON.stringify(envelope)]
    );

    await client.query('COMMIT');
    setImmediate(flushTransactionalOutbox);

    res.json({ message: 'Certificate revoked successfully', certNumber });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

if (process.env.NODE_ENV !== 'test') {
  broker.connect()
    .then(async () => {
      // Subscribe to BatchApproved events with durable queue
      await broker.subscribe('certificate-service.batch-approved', ['skillpass.batch.approved'], async (envelope: any) => {
        await handleBatchApprovedEvent(envelope);
      });
    })
    .catch((err) => logger.warn({ err }, 'RabbitMQ background connection will retry'));

  setInterval(flushTransactionalOutbox, 3000);

  app.listen(port, () => {
    logger.info({ port }, `${serviceName} listening on port ${port}`);
  });
}

export { app, pgPool, redisClient, broker };
