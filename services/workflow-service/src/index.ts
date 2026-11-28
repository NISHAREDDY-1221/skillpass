import * as express from 'express';
import { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import * as dotenv from 'dotenv';
import { Pool } from 'pg';
import Redis from 'ioredis';
import * as crypto from 'crypto';
import { createLogger } from '@skillpass/logger';
import { MessageBroker } from '@skillpass/messaging';
import { verifyToken, UserRole } from '@skillpass/auth';
import { createEventEnvelope, SkillPassEvents } from '@skillpass/contracts';

dotenv.config();

const expressApp = (express as any).default || express;
const app = expressApp();
const port = process.env.PORT || 4002;
const serviceName = 'workflow-service';
const logger = createLogger({ serviceName });

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Correlation ID & Request logging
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

const dbUrl = process.env.WORKFLOW_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://workflow_user:workflow_pass_2026@localhost:5433/workflow_db';
const pgPool = new Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisClient = new Redis({ host: redisHost, port: redisPort, lazyConnect: true, retryStrategy: () => 1000 });

const rmqUrl = process.env.RABBITMQ_URL || 'amqp://skillpass_user:skillpass_rmq_pass_2026@localhost:5672';
const broker = new MessageBroker({ url: rmqUrl, serviceName });

// Seed Default Course and Immutable Rule
async function seedDefaultCourses() {
  await pgPool.query(`
    INSERT INTO courses (code, title, description, min_attendance_pct, min_theory_marks, min_practical_marks, rule_version)
    VALUES ('COURSE_SOLAR_TECH', 'Solar Energy Systems Technician', 'Govt certified solar photovoltaic installation and testing', 75, 40, 50, 1)
    ON CONFLICT (code) DO NOTHING;
  `);
}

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

// SSE Connection Management for Live Updates
const sseClients = new Set<Response>();

app.get('/api/workflow/events', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);
  res.write(`data: ${JSON.stringify({ type: 'CONNECTED', message: 'SSE stream connected' })}\n\n`);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

function broadcastEvent(type: string, data: any) {
  const msg = `data: ${JSON.stringify({ type, data, timestamp: new Date().toISOString() })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(msg);
    } catch (e) {
      sseClients.delete(client);
    }
  }
}

// Transactional Outbox Worker: publishes pending events to RabbitMQ with Publisher Confirms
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
        logger.info({ eventId: row.event_id, type: row.event_type }, 'Outbox event published successfully');
      } catch (publishErr) {
        logger.error({ publishErr, eventId: row.event_id }, 'Failed to publish outbox event. Will retry.');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error checking transactional outbox');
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

// LIST COURSES & IMMUTABLE RULES
app.get('/api/workflow/courses', async (req: Request, res: Response) => {
  try {
    const result = await pgPool.query('SELECT * FROM courses ORDER BY code');
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// UPDATE COURSE RULES (Creates new rule_version, preserving existing history)
app.post('/api/workflow/courses/:code/rules', authenticate, requireRole('STATE_OFFICER'), async (req: Request, res: Response) => {
  const { min_attendance_pct, min_theory_marks, min_practical_marks } = req.body;
  const courseCode = req.params.code;

  try {
    const updateRes = await pgPool.query(
      `UPDATE courses
       SET min_attendance_pct = COALESCE($1, min_attendance_pct),
           min_theory_marks = COALESCE($2, min_theory_marks),
           min_practical_marks = COALESCE($3, min_practical_marks),
           rule_version = rule_version + 1,
           updated_at = NOW()
       WHERE code = $4
       RETURNING *`,
      [min_attendance_pct, min_theory_marks, min_practical_marks, courseCode]
    );

    if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Course not found' });
    res.json({ message: 'Course rules updated to new version', course: updateRes.rows[0] });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// CREATE BATCH AND ATOMICALLY IMPORT CANDIDATES
app.post('/api/workflow/batches', authenticate, requireRole('TRAINING_CENTER_ADMIN'), async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { courseCode, batchCode, candidates } = req.body;

  if (!courseCode || !batchCode || !Array.isArray(candidates) || candidates.length === 0) {
    return res.status(400).json({ error: 'Course code, batch code, and non-empty candidates list required' });
  }

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    // Fetch course & current active rule version
    const courseRes = await client.query('SELECT * FROM courses WHERE code = $1', [courseCode]);
    if (courseRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Course not found' });
    }
    const course = courseRes.rows[0];

    // Validate ALL candidate rows upfront before inserting any
    const validationErrors: Array<{ row: number; candidateId?: string; error: string }> = [];
    const seenIds = new Set<string>();

    candidates.forEach((c: any, idx: number) => {
      const rowNum = idx + 1;
      if (!c.candidateId || typeof c.candidateId !== 'string') {
        validationErrors.push({ row: rowNum, error: 'candidateId is required and must be a string' });
      } else if (seenIds.has(c.candidateId)) {
        validationErrors.push({ row: rowNum, candidateId: c.candidateId, error: 'Duplicate candidateId in import list' });
      } else {
        seenIds.add(c.candidateId);
      }

      if (!c.name || typeof c.name !== 'string') {
        validationErrors.push({ row: rowNum, error: 'name is required' });
      }
      if (typeof c.attendancePct !== 'number' || c.attendancePct < 0 || c.attendancePct > 100) {
        validationErrors.push({ row: rowNum, error: 'attendancePct must be a number between 0 and 100' });
      }
      if (typeof c.theoryMarks !== 'number' || c.theoryMarks < 0 || c.theoryMarks > 100) {
        validationErrors.push({ row: rowNum, error: 'theoryMarks must be a number between 0 and 100' });
      }
      if (typeof c.practicalMarks !== 'number' || c.practicalMarks < 0 || c.practicalMarks > 100) {
        validationErrors.push({ row: rowNum, error: 'practicalMarks must be a number between 0 and 100' });
      }
    });

    if (validationErrors.length > 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: 'Validation failed on import payload. Zero records were inserted.',
        errors: validationErrors,
      });
    }

    // Insert Batch
    const batchId = 'batch_' + crypto.randomUUID().substring(0, 12);
    const districtId = user.districtId || 'DIST_DELHI_SOUTH';
    const centerId = user.centerId || 'CENTER_DL_001';

    await client.query(
      `INSERT INTO batches (id, batch_code, course_code, center_id, district_id, status, rule_version, total_candidates)
       VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7)`,
      [batchId, batchCode, courseCode, centerId, districtId, course.rule_version, candidates.length]
    );

    // Evaluate eligibility per candidate against immutable rule version
    let eligibleCount = 0;
    for (const c of candidates) {
      const fails: string[] = [];
      if (c.attendancePct < course.min_attendance_pct) fails.push(`Attendance ${c.attendancePct}% < ${course.min_attendance_pct}%`);
      if (c.theoryMarks < course.min_theory_marks) fails.push(`Theory marks ${c.theoryMarks} < ${course.min_theory_marks}`);
      if (c.practicalMarks < course.min_practical_marks) fails.push(`Practical marks ${c.practicalMarks} < ${course.min_practical_marks}`);

      const isEligible = fails.length === 0;
      if (isEligible) eligibleCount++;
      const reason = isEligible ? 'Passed all minimum eligibility criteria' : fails.join('; ');

      const candPk = 'cnd_' + crypto.randomUUID().substring(0, 12);
      await client.query(
        `INSERT INTO candidates (id, batch_id, candidate_id, name, email, phone, attendance_pct, theory_marks, practical_marks, is_eligible, eligibility_reason, rule_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          candPk,
          batchId,
          c.candidateId,
          c.name,
          c.email || `${c.candidateId}@example.com`,
          c.phone || '+919876543210',
          c.attendancePct,
          c.theoryMarks,
          c.practicalMarks,
          isEligible,
          reason,
          course.rule_version,
        ]
      );
    }

    await client.query(`UPDATE batches SET eligible_candidates = $1 WHERE id = $2`, [eligibleCount, batchId]);
    await client.query('COMMIT');

    broadcastEvent('BATCH_CREATED', { batchId, batchCode, total: candidates.length, eligibleCount });
    res.status(201).json({
      message: 'Batch and candidates imported successfully',
      batch: { id: batchId, batchCode, courseCode, totalCandidates: candidates.length, eligibleCandidates: eligibleCount },
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err }, 'Error creating batch');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET BATCH DETAILS & CANDIDATES
app.get('/api/workflow/batches/:id', async (req: Request, res: Response) => {
  try {
    const batchRes = await pgPool.query('SELECT * FROM batches WHERE id = $1', [req.params.id]);
    if (batchRes.rows.length === 0) return res.status(404).json({ error: 'Batch not found' });

    const candsRes = await pgPool.query('SELECT * FROM candidates WHERE batch_id = $1 ORDER BY is_eligible DESC, name ASC', [req.params.id]);
    const approvalsRes = await pgPool.query('SELECT * FROM workflow_approvals WHERE batch_id = $1 ORDER BY created_at ASC', [req.params.id]);

    res.json({
      batch: batchRes.rows[0],
      candidates: candsRes.rows,
      approvals: approvalsRes.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// LIST ALL BATCHES
app.get('/api/workflow/batches', async (req: Request, res: Response) => {
  try {
    const resList = await pgPool.query('SELECT * FROM batches ORDER BY created_at DESC');
    res.json(resList.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// SUBMIT BATCH FOR APPROVAL
app.post('/api/workflow/batches/:id/submit', authenticate, requireRole('TRAINING_CENTER_ADMIN'), async (req: Request, res: Response) => {
  try {
    const result = await pgPool.query(
      `UPDATE batches SET status = 'PENDING_DISTRICT_1', updated_at = NOW() WHERE id = $1 AND status = 'DRAFT' RETURNING *`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'Batch not in DRAFT status or not found' });
    }
    broadcastEvent('BATCH_SUBMITTED', { batchId: req.params.id, status: 'PENDING_DISTRICT_1' });
    res.json({ message: 'Batch submitted for District Officer 1 review', batch: result.rows[0] });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// DISTRICT APPROVAL (Enforces 2 distinct officers with row locks)
app.post('/api/workflow/batches/:id/district-approve', authenticate, requireRole('DISTRICT_OFFICER'), async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { decision, comments } = req.body; // APPROVED, REJECTED, RETURNED
  const batchId = req.params.id;

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    // SELECT ... FOR UPDATE prevents concurrent duplicate transitions
    const batchRes = await client.query('SELECT * FROM batches WHERE id = $1 FOR UPDATE', [batchId]);
    if (batchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found' });
    }
    const batch = batchRes.rows[0];

    // Check existing approvals for this batch
    const priorApprovals = await client.query(
      'SELECT * FROM workflow_approvals WHERE batch_id = $1 AND stage IN (\'DISTRICT_1\', \'DISTRICT_2\')',
      [batchId]
    );

    let currentStage = '';
    let nextStatus = '';

    if (batch.status === 'PENDING_DISTRICT_1') {
      currentStage = 'DISTRICT_1';
      nextStatus = decision === 'APPROVED' ? 'PENDING_DISTRICT_2' : decision === 'RETURNED' ? 'DRAFT' : 'REJECTED';
    } else if (batch.status === 'PENDING_DISTRICT_2') {
      currentStage = 'DISTRICT_2';

      // MUST NOT be the same officer who approved District 1
      const d1Approval = priorApprovals.rows.find((a: any) => a.stage === 'DISTRICT_1');
      if (d1Approval && d1Approval.officer_id === user.userId) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Dual-officer rule violated: District Officer 2 must be distinct from District Officer 1',
        });
      }

      // Check Quality Review condition: batches with >= 50 candidates require quality review
      if (decision === 'APPROVED') {
        nextStatus = batch.total_candidates >= 50 ? 'PENDING_QUALITY_REVIEW' : 'PENDING_STATE_APPROVAL';
      } else {
        nextStatus = decision === 'RETURNED' ? 'DRAFT' : 'REJECTED';
      }
    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Batch status ${batch.status} is not awaiting district review` });
    }

    // Persist Approval Record
    const approvalId = 'appr_' + crypto.randomUUID().substring(0, 12);
    await client.query(
      `INSERT INTO workflow_approvals (id, batch_id, stage, officer_id, officer_name, officer_role, decision, comments, rule_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [approvalId, batchId, currentStage, user.userId, user.email, user.role, decision, comments || '', batch.rule_version]
    );

    // Update batch status
    await client.query('UPDATE batches SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, batchId]);
    await client.query('COMMIT');

    broadcastEvent('WORKFLOW_TRANSITION', { batchId, stage: currentStage, decision, nextStatus });
    res.json({ message: `District review stage ${currentStage} recorded`, nextStatus });
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err }, 'Error in district approval');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// QUALITY REVIEW APPROVAL (Required for batches >= 50 candidates)
app.post('/api/workflow/batches/:id/quality-approve', authenticate, requireRole('QUALITY_REVIEWER'), async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { decision, comments } = req.body;
  const batchId = req.params.id;

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const batchRes = await client.query('SELECT * FROM batches WHERE id = $1 FOR UPDATE', [batchId]);
    if (batchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found' });
    }
    const batch = batchRes.rows[0];

    if (batch.status !== 'PENDING_QUALITY_REVIEW') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Batch is not awaiting Quality Review' });
    }

    const nextStatus = decision === 'APPROVED' ? 'PENDING_STATE_APPROVAL' : decision === 'RETURNED' ? 'DRAFT' : 'REJECTED';
    const approvalId = 'appr_' + crypto.randomUUID().substring(0, 12);

    await client.query(
      `INSERT INTO workflow_approvals (id, batch_id, stage, officer_id, officer_name, officer_role, decision, comments, rule_version)
       VALUES ($1, $2, 'QUALITY_REVIEW', $3, $4, $5, $6, $7, $8)`,
      [approvalId, batchId, user.userId, user.email, user.role, decision, comments || '', batch.rule_version]
    );

    await client.query('UPDATE batches SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, batchId]);
    await client.query('COMMIT');

    broadcastEvent('WORKFLOW_TRANSITION', { batchId, stage: 'QUALITY_REVIEW', decision, nextStatus });
    res.json({ message: 'Quality review recorded', nextStatus });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// STATE APPROVAL & TRANSACTIONAL OUTBOX EVENT GENERATION
app.post('/api/workflow/batches/:id/state-approve', authenticate, requireRole('STATE_OFFICER'), async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { decision, comments } = req.body;
  const batchId = req.params.id;

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const batchRes = await client.query('SELECT * FROM batches WHERE id = $1 FOR UPDATE', [batchId]);
    if (batchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found' });
    }
    const batch = batchRes.rows[0];

    if (batch.status !== 'PENDING_STATE_APPROVAL') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Batch is not awaiting State Approval' });
    }

    const nextStatus = decision === 'APPROVED' ? 'APPROVED' : decision === 'RETURNED' ? 'DRAFT' : 'REJECTED';
    const approvalId = 'appr_' + crypto.randomUUID().substring(0, 12);

    await client.query(
      `INSERT INTO workflow_approvals (id, batch_id, stage, officer_id, officer_name, officer_role, decision, comments, rule_version)
       VALUES ($1, $2, 'STATE_APPROVAL', $3, $4, $5, $6, $7, $8)`,
      [approvalId, batchId, user.userId, user.email, user.role, decision, comments || '', batch.rule_version]
    );

    await client.query('UPDATE batches SET status = $1, updated_at = NOW() WHERE id = $2', [nextStatus, batchId]);

    // IF APPROVED: Write BatchApproved event to Transactional Outbox inside the exact same transaction
    if (decision === 'APPROVED') {
      const eligibleCandidates = await client.query(
        'SELECT * FROM candidates WHERE batch_id = $1 AND is_eligible = TRUE',
        [batchId]
      );

      const eventPayload = {
        batchId: batch.id,
        batchCode: batch.batch_code,
        courseCode: batch.course_code,
        ruleVersion: batch.rule_version,
        eligibleCandidates: eligibleCandidates.rows.map((c: any) => ({
          candidateId: c.candidate_id,
          candidateName: c.name,
          email: c.email,
          phone: c.phone,
        })),
        approvedBy: user.userId,
        approvedAt: new Date().toISOString(),
      };

      const envelope = createEventEnvelope({
        eventType: 'skillpass.batch.approved.v1',
        aggregateId: batch.id,
        aggregateVersion: batch.rule_version,
        correlationId: (req.headers['x-correlation-id'] as string) || crypto.randomUUID(),
        payload: eventPayload,
      });

      const outboxId = 'ob_' + crypto.randomUUID().substring(0, 12);
      await client.query(
        `INSERT INTO transactional_outbox (id, event_id, event_type, routing_key, payload, status)
         VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
        [outboxId, envelope.eventId, envelope.eventType, 'skillpass.batch.approved', JSON.stringify(envelope)]
      );
    }

    await client.query('COMMIT');

    // Trigger asynchronous outbox dispatch immediately
    setImmediate(flushTransactionalOutbox);

    broadcastEvent('WORKFLOW_TRANSITION', { batchId, stage: 'STATE_APPROVAL', decision, nextStatus });
    res.json({ message: 'State approval recorded. Batch approved.', nextStatus });
  } catch (err: any) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// START SERVICE & OUTBOX TIMER
if (process.env.NODE_ENV !== 'test') {
  broker.connect().catch((err) => {
    logger.warn({ err }, 'RabbitMQ background connection will retry');
  });

  seedDefaultCourses()
    .then(() => logger.info('Default courses seeded'))
    .catch((err) => logger.error({ err }, 'Error seeding courses'));

  // Periodic Outbox flush every 3 seconds for resilience
  setInterval(flushTransactionalOutbox, 3000);

  app.listen(port, () => {
    logger.info({ port }, `${serviceName} listening on port ${port}`);
  });
}

export { app, pgPool, redisClient, broker };
