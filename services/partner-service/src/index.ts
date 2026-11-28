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
const port = process.env.PORT || 4006;
const serviceName = 'partner-service';
const logger = createLogger({ serviceName });

app.use(cors());
app.use(express.json({ limit: '10mb' }));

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

const dbUrl = process.env.DATABASE_URL || 'postgresql://partner_user:partner_pass_2026@localhost:5432/partner_db';
const pgPool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });

// Dedicated Verification DB connection to query read model in bulk without cross-network 1000-call HTTP loops
const verifDbUrl = process.env.VERIFICATION_DATABASE_URL || 'postgresql://verification_user:verification_pass_2026@localhost:5432/verification_db';
const verifPool = new Pool({ connectionString: verifDbUrl, connectionTimeoutMillis: 2000 });

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisClient = new Redis({ host: redisHost, port: redisPort, lazyConnect: true, retryStrategy: () => 1000 });

const rmqUrl = process.env.RABBITMQ_URL || 'amqp://skillpass_user:skillpass_rmq_pass_2026@localhost:5672';
const broker = new MessageBroker({ url: rmqUrl, serviceName });

function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key + '_partner_salt_2026').digest('hex');
}

// Seed Demo Partner
async function seedDemoPartner() {
  const rawKey = 'pk_live_skillpass_partner_corp_999';
  const hashed = hashApiKey(rawKey);
  await pgPool.query(
    `INSERT INTO partners (id, name, api_key_hash, rate_limit_per_min, webhook_url, webhook_secret)
     VALUES ('partner_corp_1', 'National Skill Recruitment Agency Ltd', $1, 1000, 'http://localhost:4006/api/mock-partner/webhook', 'whsec_skillpass_secret_2026')
     ON CONFLICT (api_key_hash) DO NOTHING`,
    [hashed]
  );
}

// API Key Authentication Middleware & Rate Limiting
async function authenticateApiKey(req: Request, res: Response, next: NextFunction) {
  const apiKey = req.headers['x-api-key'] as string;
  if (!apiKey) {
    return res.status(401).json({ error: 'x-api-key header required' });
  }

  try {
    const hashed = hashApiKey(apiKey);
    const partnerRes = await pgPool.query('SELECT * FROM partners WHERE api_key_hash = $1 AND is_active = TRUE', [hashed]);
    if (partnerRes.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or inactive API Key' });
    }

    const partner = partnerRes.rows[0];
    (req as any).partner = partner;

    // Sliding window rate limiting in Redis
    try {
      const windowKey = `ratelimit:${partner.id}:${Math.floor(Date.now() / 60000)}`;
      const current = await redisClient.incr(windowKey);
      if (current === 1) await redisClient.expire(windowKey, 65);

      if (current > partner.rate_limit_per_min) {
        return res.status(429).json({
          error: 'Rate limit exceeded',
          limit: partner.rate_limit_per_min,
          retryAfterSeconds: 60,
        });
      }
    } catch (e) {
      // Redis failover allows request through if cache is down
      logger.warn({ error: e }, 'Redis rate limit check skipped');
    }

    next();
  } catch (err: any) {
    res.status(500).json({ error: err.message });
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

// HIGH-THROUGHPUT BULK VERIFICATION (Accepts up to 1000 items in ONE database query)
app.post('/api/partners/bulk-verify', authenticateApiKey, async (req: Request, res: Response) => {
  const { certificateNumbers } = req.body;
  const partner = (req as any).partner;

  if (!Array.isArray(certificateNumbers) || certificateNumbers.length === 0) {
    return res.status(400).json({ error: 'certificateNumbers array required' });
  }
  if (certificateNumbers.length > 1000) {
    return res.status(400).json({ error: 'Maximum batch size exceeded (limit: 1000 items per request)' });
  }

  try {
    // Single efficient SQL query with ANY($1::text[])
    const verifRes = await verifPool.query(
      `SELECT certificate_number, masked_name, course_code, status, version, replacement_number, revocation_reason, issued_at
       FROM verification_read_model
       WHERE certificate_number = ANY($1::text[])`,
      [certificateNumbers]
    );

    const lookupMap = new Map<string, any>();
    for (const row of verifRes.rows) {
      lookupMap.set(row.certificate_number, row);
    }

    // Prepare response preserving order
    const results = certificateNumbers.map((num: string) => {
      const match = lookupMap.get(num);
      if (match) {
        return {
          certificateNumber: num,
          status: match.status,
          candidate: match.masked_name,
          courseCode: match.course_code,
          issuedAt: match.issued_at,
          replacement: match.replacement_number || null,
          revocationReason: match.revocation_reason || null,
        };
      } else {
        return {
          certificateNumber: num,
          status: 'NOT_FOUND',
        };
      }
    });

    // Record lookups for billing and partner tracking
    const client = await pgPool.connect();
    try {
      for (const num of certificateNumbers) {
        await client.query(
          `INSERT INTO partner_lookups (id, partner_id, certificate_number) VALUES ($1, $2, $3)`,
          ['plk_' + crypto.randomUUID().substring(0, 12), partner.id, num]
        );
      }
    } finally {
      client.release();
    }

    res.json({
      partner: partner.name,
      totalRequested: certificateNumbers.length,
      found: verifRes.rows.length,
      results,
    });
  } catch (err: any) {
    logger.error({ err }, 'Error in bulk verification');
    res.status(500).json({ error: err.message });
  }
});

// WEBHOOK SIGNATURE & RETRY DISPATCHER
export function signWebhookPayload(payload: string, secret: string, timestamp: number): string {
  const signaturePayload = `${timestamp}.${payload}`;
  return crypto.createHmac('sha256', secret).update(signaturePayload).digest('hex');
}

// CONSUMER: Handle Revocation and Replacement events to notify partners
export async function handleWebhookEvent(event: EventEnvelope<any>) {
  const partnersRes = await pgPool.query('SELECT * FROM partners WHERE webhook_url IS NOT NULL AND is_active = TRUE');
  for (const partner of partnersRes.rows) {
    const timestamp = Date.now();
    const payloadStr = JSON.stringify(event);
    const signature = signWebhookPayload(payloadStr, partner.webhook_secret || 'default_secret', timestamp);

    await pgPool.query(
      `INSERT INTO webhook_jobs (id, partner_id, event_type, payload, signature, status)
       VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
      ['whj_' + crypto.randomUUID().substring(0, 12), partner.id, event.eventType, payloadStr, signature]
    );

    logger.info({ partnerId: partner.id, eventType: event.eventType, signature }, 'Dispatched partner webhook job');
  }
}

// MOCK PARTNER WEBHOOK RECEIVER (For local automated testing & demo)
app.post('/api/mock-partner/webhook', (req: Request, res: Response) => {
  const signature = req.headers['x-skillpass-signature'];
  const timestamp = req.headers['x-skillpass-timestamp'];
  logger.info({ signature, timestamp, body: req.body }, 'Mock Partner Webhook received payload successfully');
  res.status(200).json({ received: true, acknowledgedAt: new Date().toISOString() });
});

if (process.env.NODE_ENV !== 'test') {
  broker.connect()
    .then(async () => {
      await broker.subscribe(
        'partner-service.webhooks',
        ['skillpass.certificate.revoked', 'skillpass.certificate.replaced'],
        async (envelope: any) => {
          await handleWebhookEvent(envelope);
        }
      );
    })
    .catch((err) => logger.warn({ err }, 'RabbitMQ background connection will retry'));

  seedDemoPartner()
    .then(() => logger.info('Demo partner seeded'))
    .catch((err) => logger.error({ err }, 'Error seeding partner'));

  app.listen(port, () => {
    logger.info({ port }, `${serviceName} listening on port ${port}`);
  });
}

export { app, pgPool, verifPool, redisClient, broker };
