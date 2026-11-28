import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import Redis from 'ioredis';
import crypto from 'crypto';
import { createLogger } from '@skillpass/logger';
import { MessageBroker } from '@skillpass/messaging';
import { signToken, verifyToken, UserRole } from '@skillpass/auth';

dotenv.config();

const app = express();
const port = process.env.PORT || 4001;
const serviceName = 'identity-service';
const logger = createLogger({ serviceName });

app.use(cors());
app.use(express.json());

// Correlation ID middleware & Request logging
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

const dbUrl = process.env.IDENTITY_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://identity_user:identity_pass_2026@localhost:5433/identity_db';
const pgPool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisClient = new Redis({ host: redisHost, port: redisPort, lazyConnect: true, retryStrategy: () => 1000 });

const rmqUrl = process.env.RABBITMQ_URL || 'amqp://skillpass_user:skillpass_rmq_pass_2026@localhost:5672';
const broker = new MessageBroker({ url: rmqUrl, serviceName });

function hashPassword(password: string): string {
  return crypto.createHash('sha256').update(password + '_skillpass_salt_2026').digest('hex');
}

// Seed Demo Users if empty
async function seedDemoUsers() {
  const demoUsers = [
    {
      id: 'usr_center_1',
      email: 'center@skillpass.gov.in',
      password: 'password123',
      name: 'South Delhi Skill Center',
      role: 'TRAINING_CENTER_ADMIN',
      district_id: 'DIST_DELHI_SOUTH',
      center_id: 'CENTER_DL_001',
    },
    {
      id: 'usr_district_1',
      email: 'district1@skillpass.gov.in',
      password: 'password123',
      name: 'Officer Rajesh Kumar (District 1)',
      role: 'DISTRICT_OFFICER',
      district_id: 'DIST_DELHI_SOUTH',
      center_id: null,
    },
    {
      id: 'usr_district_2',
      email: 'district2@skillpass.gov.in',
      password: 'password123',
      name: 'Officer Priya Sharma (District 2)',
      role: 'DISTRICT_OFFICER',
      district_id: 'DIST_DELHI_SOUTH',
      center_id: null,
    },
    {
      id: 'usr_quality_1',
      email: 'quality@skillpass.gov.in',
      password: 'password123',
      name: 'Dr. Anita Roy (Quality Reviewer)',
      role: 'QUALITY_REVIEWER',
      district_id: 'DIST_DELHI_SOUTH',
      center_id: null,
    },
    {
      id: 'usr_state_1',
      email: 'state@skillpass.gov.in',
      password: 'password123',
      name: 'Director Amit Verma (State Officer)',
      role: 'STATE_OFFICER',
      district_id: null,
      center_id: null,
    },
    {
      id: 'usr_candidate_1',
      email: 'rahul.sharma@example.com',
      password: 'password123',
      name: 'Rahul Sharma',
      role: 'CANDIDATE',
      district_id: 'DIST_DELHI_SOUTH',
      center_id: 'CENTER_DL_001',
    },
  ];

  for (const u of demoUsers) {
    await pgPool.query(
      `INSERT INTO users (id, email, password_hash, name, role, district_id, center_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (email) DO NOTHING`,
      [u.id, u.email, hashPassword(u.password), u.name, u.role, u.district_id, u.center_id]
    );
  }
}

// Authentication Middleware
export function authenticate(req: Request, res: Response, next: NextFunction) {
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

// Role Authorization Middleware
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user;
    if (!user || !allowedRoles.includes(user.role)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient privileges for this role' });
    }
    next();
  };
}

// Liveness Check
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({
    status: 'UP',
    service: serviceName,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// Readiness Check
app.get('/ready', async (req: Request, res: Response) => {
  const checks: Record<string, string> = { database: 'UNKNOWN', redis: 'UNKNOWN', messaging: 'UNKNOWN' };
  let allReady = true;

  try {
    const client = await pgPool.connect();
    await client.query('SELECT 1');
    client.release();
    checks.database = 'UP';
  } catch (err: any) {
    checks.database = `DOWN (${err.message || 'connection failed'})`;
    allReady = false;
  }

  try {
    if (redisClient.status !== 'ready' && redisClient.status !== 'connecting') {
      await redisClient.connect();
    }
    await redisClient.ping();
    checks.redis = 'UP';
  } catch (err: any) {
    checks.redis = `DOWN (${err.message || 'connection failed'})`;
    allReady = false;
  }

  try {
    const isBrokerHealthy = await broker.isHealthy();
    checks.messaging = isBrokerHealthy ? 'UP' : 'INITIALIZING';
    if (!isBrokerHealthy) allReady = false;
  } catch (err: any) {
    checks.messaging = `DOWN (${err.message || 'connection failed'})`;
    allReady = false;
  }

  res.status(allReady ? 200 : 503).json({
    status: allReady ? 'READY' : 'NOT_READY',
    service: serviceName,
    checks,
    timestamp: new Date().toISOString(),
  });
});

// LOGIN ENDPOINT
app.post('/api/auth/login', async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password required' });
  }

  try {
    const result = await pgPool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = result.rows[0];
    if (user.password_hash !== hashPassword(password)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = signToken({
      userId: user.id,
      email: user.email,
      role: user.role as UserRole,
      districtId: user.district_id,
      centerId: user.center_id,
    });

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        districtId: user.district_id,
        centerId: user.center_id,
      },
    });
  } catch (err: any) {
    logger.error({ err }, 'Login error');
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DEMO ACCOUNTS LIST (For rapid UI switching)
app.get('/api/auth/demo-users', async (req: Request, res: Response) => {
  try {
    const result = await pgPool.query('SELECT id, email, name, role, district_id, center_id FROM users ORDER BY role');
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch demo users' });
  }
});

// GET CURRENT USER PROFILE
app.get('/api/auth/me', authenticate, (req: Request, res: Response) => {
  res.json({ user: (req as any).user });
});

// PUBLIC REGISTRATION (NEVER allows privileged roles - defaults strictly to CANDIDATE)
app.post('/api/auth/register', async (req: Request, res: Response) => {
  const { email, password, name } = req.body;
  if (!email || !password || !name) {
    return res.status(400).json({ error: 'Name, email, and password required' });
  }

  try {
    const id = 'usr_' + crypto.randomUUID().substring(0, 12);
    // Hardcoded CANDIDATE role ensures zero privilege escalation
    const role: UserRole = 'CANDIDATE';
    await pgPool.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, email, hashPassword(password), name, role]
    );

    const token = signToken({ userId: id, email, role });
    res.status(201).json({ token, user: { id, email, name, role } });
  } catch (err: any) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'User already exists with this email' });
    }
    res.status(500).json({ error: 'Registration failed' });
  }
});

if (process.env.NODE_ENV !== 'test') {
  broker.connect().catch((err) => {
    logger.warn({ err }, 'RabbitMQ background connection will retry');
  });

  seedDemoUsers()
    .then(() => logger.info('Demo users verified and seeded'))
    .catch((err) => logger.error({ err }, 'Error seeding demo users'));

  app.listen(port, () => {
    logger.info({ port }, `${serviceName} listening on port ${port}`);
  });
}

export { app, pgPool, redisClient, broker };
