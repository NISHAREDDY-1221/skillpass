import * as pinoModule from 'pino';
const pino = (pinoModule as any).default || pinoModule;

export interface LoggerOptions {
  serviceName: string;
  level?: string;
}

export function createLogger(options: LoggerOptions) {
  return pino({
    name: options.serviceName,
    level: options.level || process.env.LOG_LEVEL || 'info',
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    base: {
      service: options.serviceName,
      env: process.env.NODE_ENV || 'development',
    },
  });
}

export type Logger = ReturnType<typeof createLogger>;
