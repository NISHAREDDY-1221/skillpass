import { EventEnvelope } from '@skillpass/contracts';
import { createLogger, Logger } from '@skillpass/logger';

// AMQP type interfaces for resilient compilation with or without installed amqplib types
export interface AmqpConnection {
  createConfirmChannel(): Promise<AmqpConfirmChannel>;
  createChannel(): Promise<AmqpChannel>;
  on(event: string, listener: (...args: any[]) => void): void;
  close(): Promise<void>;
}

export interface AmqpChannel {
  prefetch(count: number): Promise<void>;
  assertExchange(exchange: string, type: string, options?: Record<string, any>): Promise<any>;
  assertQueue(queue: string, options?: Record<string, any>): Promise<any>;
  bindQueue(queue: string, source: string, pattern: string): Promise<any>;
  consume(queue: string, onMessage: (msg: any) => void, options?: Record<string, any>): Promise<any>;
  ack(message: any, allUpTo?: boolean): void;
  nack(message: any, allUpTo?: boolean, requeue?: boolean): void;
  close(): Promise<void>;
}

export interface AmqpConfirmChannel extends AmqpChannel {
  publish(
    exchange: string,
    routingKey: string,
    content: any,
    options?: Record<string, any>,
    callback?: (err: any, ok: any) => void
  ): boolean;
}

export interface BrokerOptions {
  url: string;
  serviceName: string;
  exchangeName?: string;
  deadLetterExchange?: string;
  maxReconnectAttempts?: number;
  reconnectDelayMs?: number;
}

export class MessageBroker {
  private connection: AmqpConnection | null = null;
  private publishChannel: AmqpConfirmChannel | null = null;
  private consumeChannel: AmqpChannel | null = null;
  private isConnecting = false;
  private readonly logger: Logger;
  private readonly exchange: string;
  private readonly dlxExchange: string;

  constructor(private readonly options: BrokerOptions) {
    this.exchange = options.exchangeName || 'skillpass.events';
    this.dlxExchange = options.deadLetterExchange || 'skillpass.events.dlx';
    this.logger = createLogger({ serviceName: `${options.serviceName}:broker` });
  }

  public async connect(): Promise<void> {
    if (this.connection || this.isConnecting) return;
    this.isConnecting = true;

    try {
      this.logger.info({ url: this.options.url }, 'Connecting to RabbitMQ...');
      // Dynamic import allows execution without static resolution crash in TypeScript
      const amqplibModule = await import('amqplib');
      const amqplib = (amqplibModule as any).default || amqplibModule;
      const conn: AmqpConnection = await amqplib.connect(this.options.url);
      this.connection = conn;

      conn.on('error', (err: unknown) => {
        this.logger.error({ err }, 'RabbitMQ connection error');
      });

      conn.on('close', () => {
        this.logger.warn('RabbitMQ connection closed. Attempting reconnect...');
        this.connection = null;
        this.publishChannel = null;
        this.consumeChannel = null;
        this.scheduleReconnect();
      });

      // Publisher Confirm Channel
      const pubChannel = await conn.createConfirmChannel();
      await pubChannel.assertExchange(this.exchange, 'topic', { durable: true });
      await pubChannel.assertExchange(this.dlxExchange, 'topic', { durable: true });
      this.publishChannel = pubChannel;

      // Consumer Channel
      const subChannel = await conn.createChannel();
      await subChannel.prefetch(10);
      this.consumeChannel = subChannel;

      this.isConnecting = false;
      this.logger.info('Connected to RabbitMQ and initialized exchanges successfully');
    } catch (error: unknown) {
      this.isConnecting = false;
      this.logger.error({ error }, 'Failed to connect to RabbitMQ');
      this.scheduleReconnect();
      throw error;
    }
  }

  private scheduleReconnect(): void {
    const delay = this.options.reconnectDelayMs || 5000;
    setTimeout(() => {
      this.connect().catch(() => {});
    }, delay);
  }

  public async isHealthy(): Promise<boolean> {
    return !!this.connection && !!this.publishChannel;
  }

  public async publish<T>(routingKey: string, event: EventEnvelope<T>): Promise<boolean> {
    if (!this.publishChannel) {
      throw new Error('Publish channel is not ready. Message cannot be dispatched.');
    }

    const payloadBuffer = typeof Buffer !== 'undefined'
      ? Buffer.from(JSON.stringify(event))
      : new TextEncoder().encode(JSON.stringify(event));

    return new Promise((resolve, reject) => {
      this.publishChannel!.publish(
        this.exchange,
        routingKey,
        payloadBuffer,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: event.eventId,
          timestamp: new Date(event.occurredAt).getTime(),
          headers: {
            correlationId: event.correlationId,
            causationId: event.causationId,
            eventType: event.eventType,
          },
        },
        (err: any) => {
          if (err) {
            this.logger.error({ err, eventId: event.eventId }, 'Broker NACKed event publish');
            reject(err);
          } else {
            this.logger.debug({ eventId: event.eventId, routingKey }, 'Broker confirmed event publish');
            resolve(true);
          }
        }
      );
    });
  }

  public async subscribe<T>(
    queueName: string,
    bindingKeys: string[],
    handler: (event: EventEnvelope<T>, rawMessage: any) => Promise<void>
  ): Promise<void> {
    if (!this.consumeChannel) {
      throw new Error('Consume channel is not ready.');
    }

    const dlqName = `${queueName}.dlq`;

    // Dead Letter Queue setup
    await this.consumeChannel.assertQueue(dlqName, { durable: true });
    for (const key of bindingKeys) {
      await this.consumeChannel.bindQueue(dlqName, this.dlxExchange, key);
    }

    // Main queue with DLX forwarding on reject
    await this.consumeChannel.assertQueue(queueName, {
      durable: true,
      deadLetterExchange: this.dlxExchange,
    });

    for (const key of bindingKeys) {
      await this.consumeChannel.bindQueue(queueName, this.exchange, key);
    }

    await this.consumeChannel.consume(
      queueName,
      async (msg: any) => {
        if (!msg) return;

        try {
          const content = msg.content.toString('utf-8');
          const envelope = JSON.parse(content) as EventEnvelope<T>;

          this.logger.info(
            { eventId: envelope.eventId, eventType: envelope.eventType, queue: queueName },
            'Processing received event'
          );

          await handler(envelope, msg);
          // Explicit manual acknowledgement on success
          this.consumeChannel?.ack(msg);
        } catch (error: unknown) {
          this.logger.error(
            { error, messageId: msg.properties?.messageId, queue: queueName },
            'Error processing event. Rejecting to Dead Letter Queue without requeue.'
          );
          // Reject and send to Dead Letter Queue (requeue = false)
          this.consumeChannel?.nack(msg, false, false);
        }
      },
      { noAck: false }
    );

    this.logger.info({ queueName, bindingKeys }, 'Subscribed to queue with DLQ routing');
  }

  public async close(): Promise<void> {
    try {
      if (this.publishChannel) await this.publishChannel.close();
      if (this.consumeChannel) await this.consumeChannel.close();
      if (this.connection) await this.connection.close();
      this.logger.info('Closed RabbitMQ connections');
    } catch (err: unknown) {
      this.logger.error({ err }, 'Error closing RabbitMQ connection');
    }
  }
}
