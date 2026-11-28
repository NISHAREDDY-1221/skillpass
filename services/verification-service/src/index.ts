import * as express from 'express';
import { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import * as dotenv from 'dotenv';
import { Pool } from 'pg';
import Redis from 'ioredis';
import * as crypto from 'crypto';
import { createLogger } from '@skillpass/logger';
import { MessageBroker } from '@skillpass/messaging';
import { EventEnvelope } from '@skillpass/contracts';

dotenv.config();

const expressApp = (express as any).default || express;
const app = expressApp();
const port = process.env.PORT || 4005;
const serviceName = 'verification-service';
const logger = createLogger({ serviceName });

app.use(cors());
app.use(express.json());

// Correlation tracking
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

const dbUrl = process.env.VERIFICATION_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://verification_user:verification_pass_2026@localhost:5433/verification_db';
const pgPool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisClient = new Redis({ host: redisHost, port: redisPort, lazyConnect: true, retryStrategy: () => 1000 });

const rmqUrl = process.env.RABBITMQ_URL || 'amqp://skillpass_user:skillpass_rmq_pass_2026@localhost:5672';
const broker = new MessageBroker({ url: rmqUrl, serviceName });

function maskName(name: string): string {
  if (!name) return 'C***';
  const parts = name.trim().split(' ');
  return parts.map(p => p.length > 2 ? p[0] + '*'.repeat(p.length - 2) + p[p.length - 1] : p[0] + '*').join(' ');
}

// Health checks (Verification operates 100% decoupled from workflow-service)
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

// Idempotent Event Processor: Updates verification read model based on event aggregates
export async function applyEventToVerificationReadModel(event: EventEnvelope<any>) {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    // 1. Deduplication check via processed_events
    const checkRes = await client.query('SELECT 1 FROM processed_events WHERE event_id = $1', [event.eventId]);
    if (checkRes.rows.length > 0) {
      logger.info({ eventId: event.eventId }, 'Event already processed in verification read model. Skipping.');
      await client.query('COMMIT');
      return;
    }

    if (event.eventType === 'skillpass.certificate.issued.v1') {
      const p = event.payload;
      await client.query(
        `INSERT INTO verification_read_model (certificate_number, candidate_id, masked_name, course_code, status, version, issued_at)
         VALUES ($1, $2, $3, $4, 'VALID', $5, $6)
         ON CONFLICT (certificate_number) DO UPDATE
         SET status = 'VALID', version = EXCLUDED.version, updated_at = NOW()
         WHERE verification_read_model.version <= EXCLUDED.version`,
        [p.certificateNumber, p.candidateId, maskName(p.candidateName), p.courseCode, p.version || 1, p.issuedAt]
      );
    } else if (event.eventType === 'skillpass.certificate.revoked.v1') {
      const p = event.payload;
      await client.query(
        `UPDATE verification_read_model
         SET status = 'REVOKED', revocation_reason = $1, version = version + 1, updated_at = NOW()
         WHERE certificate_number = $2`,
        [p.revocationReason, p.certificateNumber]
      );
    } else if (event.eventType === 'skillpass.certificate.replaced.v1') {
      const p = event.payload;
      // Mark old certificate REPLACED with reference
      await client.query(
        `UPDATE verification_read_model
         SET status = 'REPLACED', replacement_number = $1, version = version + 1, updated_at = NOW()
         WHERE certificate_number = $2`,
        [p.newCertificateNumber, p.oldCertificateNumber]
      );
      // Insert new valid certificate into read model
      await client.query(
        `INSERT INTO verification_read_model (certificate_number, candidate_id, masked_name, course_code, status, version, issued_at)
         VALUES ($1, $2, $3, $4, 'VALID', 1, $5)
         ON CONFLICT (certificate_number) DO UPDATE
         SET status = 'VALID', updated_at = NOW()`,
        [p.newCertificateNumber, p.candidateId, maskName(p.candidateName), p.courseCode, p.replacedAt]
      );
    }

    // Record processed event ID
    await client.query(
      `INSERT INTO processed_events (event_id, event_type) VALUES ($1, $2)`,
      [event.eventId, event.eventType]
    );

    await client.query('COMMIT');
    logger.info({ eventId: event.eventId, eventType: event.eventType }, 'Verification read model projected event');
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err, eventId: event.eventId }, 'Error applying event to verification read model');
    throw err;
  } finally {
    client.release();
  }
}

// PUBLIC VERIFICATION ENDPOINT (No login required, privacy-safe masked data)
app.get('/api/verify/:certNumber', async (req: Request, res: Response) => {
  const { certNumber } = req.params;

  try {
    const certRes = await pgPool.query(
      `SELECT certificate_number, masked_name, course_code, status, version, replacement_number, revocation_reason, issued_at, verified_count
       FROM verification_read_model WHERE certificate_number = $1`,
      [certNumber]
    );

    // Audit query access
    const auditId = 'aud_' + crypto.randomUUID().substring(0, 12);
    await pgPool.query(
      `INSERT INTO verification_audit_logs (id, certificate_number, source) VALUES ($1, $2, 'PUBLIC_PORTAL')`,
      [auditId, certNumber]
    );

    if (certRes.rows.length === 0) {
      return res.status(404).json({
        status: 'NOT_FOUND',
        message: 'No certificate found matching the provided registration number.',
        certificateNumber: certNumber,
      });
    }

    const cert = certRes.rows[0];

    // Increment verification counter
    await pgPool.query(
      `UPDATE verification_read_model SET verified_count = verified_count + 1, last_verified_at = NOW() WHERE certificate_number = $1`,
      [certNumber]
    );

    res.json({
      status: cert.status, // VALID, REVOKED, REPLACED
      certificateNumber: cert.certificate_number,
      candidate: cert.masked_name, // Privacy protected
      courseCode: cert.course_code,
      issuedAt: cert.issued_at,
      version: cert.version,
      replacementCertificateNumber: cert.replacement_number || null,
      revocationReason: cert.revocation_reason || null,
      verificationCount: cert.verified_count + 1,
      notice: 'This read-model record is digitally authenticated from the SkillPass event stream.',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// REPLAY & REBUILD COMMAND (To rebuild read-model from scratch)
app.post('/api/verify/rebuild-from-events', async (req: Request, res: Response) => {
  const { events } = req.body;
  if (!Array.isArray(events)) {
    return res.status(400).json({ error: 'Array of durable events required for replay' });
  }

  let replayed = 0;
  for (const event of events) {
    try {
      await applyEventToVerificationReadModel(event);
      replayed++;
    } catch (e) {
      logger.warn({ error: e }, 'Replay step error');
    }
  }

  res.json({ message: 'Verification projection rebuilt from event store', replayedCount: replayed });
});

if (process.env.NODE_ENV !== 'test') {
  broker.connect()
    .then(async () => {
      // Subscribe to all certificate lifecycle events
      await broker.subscribe(
        'verification-service.cert-events',
        ['skillpass.certificate.*'],
        async (envelope: any) => {
          await applyEventToVerificationReadModel(envelope);
        }
      );
    })
    .catch((err) => logger.warn({ err }, 'RabbitMQ background connection will retry'));

  app.listen(port, () => {
    logger.info({ port }, `${serviceName} listening on port ${port}`);
  });
}

export { app, pgPool, redisClient, broker };
