/**
 * Winston Logger with moment timezone formatting
 * Production-ready logging with console, file transports, and HTTP stream for morgan
 */

import type { TransformableInfo } from 'logform';
import moment from 'moment';
import { SPLAT } from 'triple-beam';
import { createLogger as winstonCreateLogger, format, transports, type Logger, type LoggerOptions } from 'winston';
import type TransportStream from 'winston-transport';

const { combine, timestamp, colorize, printf } = format;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const formatObject = (param: unknown): string => {
  if (isObject(param)) {
    try {
      return JSON.stringify(param);
    } catch {
      return Object.prototype.toString.call(param);
    }
  }
  if (param instanceof Error) {
    return param.stack ?? param.message;
  }
  return String(param);
};

const all = format((info: TransformableInfo) => {
  const splat = ((info as unknown as Record<PropertyKey, unknown>)[SPLAT] ?? []) as unknown[];
  const message = formatObject(info.message);
  const rest = splat.map(formatObject).join(' ');

  info.message = rest ? `${message} ${rest}` : message;
  return info;
});

const timezoneFormat = (): string => moment().format('YYYY-MM-DDTHH:mm:ss.SSS');

interface LoggerConfig {
  serviceName?: string;
  level?: string;
  enableFileLogging?: boolean;
  /** When true, suppresses debug and info logs - only error/warn shown. Use for reducing noise during RAG development. */
  suppressInfoDebug?: boolean;
}

export const createLogger = (config: LoggerConfig = {}): Logger => {
  const serviceName = config.serviceName || 'app';
  // If suppressInfoDebug is true, only show errors and warnings
  const level = config.suppressInfoDebug 
    ? 'warn' 
    : (config.level || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'));
  
  // Base transports array
  const baseTransports: TransportStream[] = [new transports.Console()];

  const logConfiguration: LoggerOptions = {
    level,
    transports: baseTransports,
    format: combine(
      all(),
      timestamp({ format: timezoneFormat }),
      colorize(),
      printf((info) => `${info.timestamp as string} [${serviceName}] ${info.level}: ${formatObject(info.message)}`),
    ),
  };

  // Production file logging
  if (process.env.NODE_ENV === 'production' || config.enableFileLogging) {
    baseTransports.push(
      new transports.File({
        filename: 'logs/combined.log',
        level: 'http',
        maxsize: 1_000_000,
      }),
      new transports.File({ 
        filename: 'logs/combined.log', 
        maxsize: 1_000_000 
      }),
      new transports.File({
        filename: 'logs/errors.log',
        level: 'error',
        maxsize: 1_000_000,
      }),
    );

    logConfiguration.exceptionHandlers = [
      new transports.File({
        filename: 'logs/exceptions.log',
        maxsize: 1_000_000,
      }),
    ];

    logConfiguration.rejectionHandlers = [
      new transports.File({
        filename: 'logs/exceptions.log',
        maxsize: 1_000_000,
      }),
    ];

    logConfiguration.exitOnError = false;
    logConfiguration.handleRejections = true;
  }

  return winstonCreateLogger(logConfiguration);
};

// Default logger instance
const defaultLogger: Logger = createLogger({ serviceName: 'default' });

/**
 * HTTP stream for use with morgan or similar HTTP logging middleware
 * Usage: app.use(morgan('combined', { stream: httpStream }));
 */
export const httpStream = {
  write(message: string): void {
    defaultLogger.http(message.trim());
  },
};

export { Logger };
export default defaultLogger;
