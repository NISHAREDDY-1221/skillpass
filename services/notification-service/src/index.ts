import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import Redis from 'ioredis';
import crypto from 'crypto';
import { createLogger } from '@skillpass/logger';
import { MessageBroker } from '@skillpass/messaging';
import { EventEnvelope } from '@skillpass/contracts';

dotenv.config();

const app = express();
const port = process.env.PORT || 4004;
const serviceName = 'notification-service';
const logger = createLogger({ serviceName });

app.use(cors());
app.use(express.json());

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

const dbUrl = process.env.DATABASE_URL || 'postgresql://notification_user:notification_pass_2026@localhost:5432/notification_db';
const pgPool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisClient = new Redis({ host: redisHost, port: redisPort, lazyConnect: true, retryStrategy: () => 1000 });

const rmqUrl = process.env.RABBITMQ_URL || 'amqp://skillpass_user:skillpass_rmq_pass_2026@localhost:5672';
const broker = new MessageBroker({ url: rmqUrl, serviceName });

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

// SIMULATED PROVIDERS (WhatsApp & SMS)
async function dispatchToWhatsApp(recipient: string, message: string): Promise<{ success: boolean; ref?: string; error?: string }> {
  // Deterministic simulation: failure for phone numbers containing '9999'
  if (recipient.includes('9999')) {
    return { success: false, error: 'WHATSAPP_UNREACHABLE_TIMEOUT' };
  }
  return { success: true, ref: 'WA_' + crypto.randomUUID().substring(0, 8) };
}

async function dispatchToSmsFallback(recipient: string, message: string): Promise<{ success: boolean; ref?: string; error?: string }> {
  return { success: true, ref: 'SMS_' + crypto.randomUUID().substring(0, 8) };
}

// CONSUMER: Handle CertificateIssued event
export async function handleCertificateIssuedEvent(event: EventEnvelope<any>) {
  const p = event.payload;
  const idempotencyKey = `cert_issued_${p.certificateNumber}_${p.version || 1}`;

  const client = await pgPool.connect();
  try {
    // 1. Persist notification job BEFORE executing delivery
    const insertRes = await client.query(
      `INSERT INTO notification_jobs (id, idempotency_key, recipient, candidate_name, certificate_number, channel, status)
       VALUES ($1, $2, $3, $4, $5, 'WHATSAPP', 'PENDING')
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      ['notif_' + crypto.randomUUID().substring(0, 12), idempotencyKey, p.phone || p.email, p.candidateName, p.certificateNumber]
    );

    if (insertRes.rows.length === 0) {
      logger.info({ idempotencyKey }, 'Notification job already recorded. Skipping duplicate.');
      return;
    }

    const job = insertRes.rows[0];
    const message = `Congratulations ${p.candidateName}! Your official SkillPass Certificate (${p.certificateNumber}) has been issued.`;

    // 2. Attempt WhatsApp delivery
    const waResult = await dispatchToWhatsApp(job.recipient, message);
    if (waResult.success) {
      await client.query(
        `UPDATE notification_jobs SET status = 'SENT', provider_ref = $1, updated_at = NOW() WHERE id = $2`,
        [waResult.ref, job.id]
      );
      logger.info({ jobId: job.id, ref: waResult.ref }, 'WhatsApp delivery successful');
    } else {
      // 3. WhatsApp failed -> Fallback immediately to SMS
      logger.warn({ jobId: job.id, error: waResult.error }, 'WhatsApp delivery failed. Triggering SMS fallback.');
      const smsResult = await dispatchToSmsFallback(job.recipient, message);
      await client.query(
        `UPDATE notification_jobs
         SET channel = 'SMS_FALLBACK', status = 'SENT', provider_ref = $1, error_message = $2, retry_count = retry_count + 1, updated_at = NOW()
         WHERE id = $3`,
        [smsResult.ref, waResult.error, job.id]
      );
      logger.info({ jobId: job.id, ref: smsResult.ref }, 'SMS fallback delivery confirmed');
    }
  } catch (err: any) {
    logger.error({ err, idempotencyKey }, 'Error processing notification job');
    throw err;
  } finally {
    client.release();
  }
}

// GET NOTIFICATIONS STATUS (For UI observability)
app.get('/api/notifications', async (req: Request, res: Response) => {
  try {
    const result = await pgPool.query('SELECT * FROM notification_jobs ORDER BY created_at DESC LIMIT 50');
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

if (process.env.NODE_ENV !== 'test') {
  broker.connect()
    .then(async () => {
      await broker.subscribe(
        'notification-service.cert-issued',
        ['skillpass.certificate.issued'],
        async (envelope: any) => {
          await handleCertificateIssuedEvent(envelope);
        }
      );
    })
    .catch((err) => logger.warn({ err }, 'RabbitMQ background connection will retry'));

  app.listen(port, () => {
    logger.info({ port }, `${serviceName} listening on port ${port}`);
  });
}

export { app, pgPool, redisClient, broker };
