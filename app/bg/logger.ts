import * as winston from 'winston';
import fs from 'fs';
import jetpack from 'fs-jetpack';
import fsReverse from 'fs-reverse';
import concat from 'concat-stream';
import pump from 'pump';
import split2 from 'split2';
import through2 from 'through2';
import { Readable } from 'stream';
import os from 'os';
import { join } from 'path';
const { combine, timestamp, json, simple, colorize, padLevels } = winston.format;
import tailFile from './lib/tail-file';

// types
// =

export interface LogQueryOpts {
  /** Which logfile to read (0 is the current one). */
  logFile?: number;
  /** Sort direction. */
  sort?: 'asc' | 'desc';
  /** Start time (ms). */
  since?: number;
  /** End time (ms). */
  until?: number;
  /** Event-slice offset. */
  offset?: number;
  /** Max number of objects to output. */
  limit?: number;
  /** Attribute filters: each key matches one value or any of a list. */
  filter?: Record<string, unknown>;
}

export type Logger = winston.Logger;

// globals
// =

var logPath: string;
const logger = winston.createLogger({
  level: 'silly',
});

// exported api
// =

export async function setup(p: string) {
  logPath = p;

  // rotate logfiles from previous runs
  await retireLogFile(5);
  for (let i = 4; i >= 0; i--) {
    await rotateLogFile(i);
  }

  const shortenKeys = winston.format((info) => {
    shortenObjKeys(info);
    return info;
  });

  logger.add(
    new winston.transports.File({
      filename: logPath,
      format: combine(shortenKeys(), timestamp(), json()),
    })
  );

  // TODO if debug (pick an env var for this)
  logger.add(
    new winston.transports.Console({
      level: 'verbose',
      format: combine(shortenKeys(), colorize(), padLevels(), simple()),
    })
  );

  logger.info('Logger started');
}

export const get = (): Logger => logger;
export const category = (category: string): Logger => logger.child({ category });
export const child = (arg: Record<string, unknown>): Logger => logger.child(arg);

/**
 * Query a slice of the log.
 */
export async function query(opts: LogQueryOpts = {}): Promise<any[]> {
  return new Promise((resolve, reject) => {
    opts.limit = opts.limit || 100;
    var readFn = opts.sort === 'desc' ? fsReverse : fs.createReadStream;
    var readStream = readFn(getLogPath(opts.logFile || 0), {
      encoding: 'utf8',
    });
    const nosplit = readFn === fsReverse; // fs-reverse splits for us
    pump(
      readPipeline(readStream, opts, nosplit),
      concat({ encoding: 'object' }, (res: any) => resolve(res)),
      reject
    );
  });
}

/**
 * Create a read stream of the log.
 */
export function stream(opts: LogQueryOpts = {}): Readable {
  var readStream = tailFile(getLogPath(opts.logFile || 0));
  return readPipeline(readStream, opts);
}

export const WEBAPI = {
  query,
  stream: (opts?: LogQueryOpts) => {
    opts = opts || {};
    var s2 = new Readable({
      read() {},
      objectMode: true,
    });
    var s1 = stream(opts);
    // convert to the emit-stream form
    s1.on('data', (v) => {
      s2.push(['data', v]);
    });
    s1.on('error', (v) => s2.push(['error', v]));
    s1.on('close', (v) => {
      s2.push(['close', v]);
      s2.destroy();
    });
    s2.on('close', () => s1.destroy());
    return s2;
  },
  async listDaemonLog() {
    var file = await new Promise<string>((resolve, reject) => {
      pump(
        fs.createReadStream(join(os.homedir(), '.hyperdrive/log.json'), {
          start: 0,
          end: 1e6,
          encoding: 'utf8',
        }),
        concat(resolve),
        reject
      );
    });
    return file
      .split('\n')
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch (e) {
          return undefined;
        }
      })
      .filter(Boolean);
  },
};

// internal methods
// =

function shortenObjKeys(obj: any) {
  for (let key in obj) {
    if (obj[key] && typeof obj[key] === 'object') {
      shortenObjKeys(obj[key]);
    }
    if (typeof obj[key] === 'string') {
      obj[key] = obj[key].replace(/[0-9a-f]{64}/gi, (k) => `${k.slice(0, 4)}..${k.slice(-2)}`);
    }
  }
}

function massageFilters(filter: any): Record<string, unknown[]> | false {
  if (filter && typeof filter === 'object') {
    // make each filter an array
    for (let k in filter) {
      filter[k] = Array.isArray(filter[k]) ? filter[k] : [filter[k]];
    }
  } else {
    filter = false;
  }
  return filter;
}

function getLogPath(num: number): string {
  if (num) return logPath + '.' + num;
  return logPath;
}

async function rotateLogFile(num: number) {
  try {
    var p = getLogPath(num);
    var info = await jetpack.inspectAsync(p);
    if (info && info.type === 'file') {
      await jetpack.moveAsync(p, getLogPath(num + 1));
    }
  } catch (err) {
    console.error('rotateLogFile failed', num, err);
  }
}

async function retireLogFile(num: number) {
  try {
    var p = getLogPath(num);
    var info = await jetpack.inspectAsync(p);
    if (info && info.type === 'file') {
      await jetpack.removeAsync(p);
    }
  } catch (err) {
    console.error('retireLogFile failed', num, err);
  }
}

function readPipeline(readStream: any, opts: LogQueryOpts, nosplit = false): any {
  var beforeOffset = 0;
  var beforeLimit = 0;
  var offset = opts.offset || 0;
  var limit = opts.limit;
  var filter = massageFilters(opts.filter);
  return pump(
    [
      readStream,
      nosplit ? undefined : split2(),
      through2.obj(function (row, enc, cb) {
        if (!row || !row.trim()) {
          // skip empty
          return cb();
        }

        // offset filter
        if (beforeOffset < offset) {
          beforeOffset++;
          return cb();
        }

        // parse
        row = JSON.parse(row);

        // timestamp range filter
        var ts = opts.since || opts.until ? new Date(row.timestamp).getTime() : null;
        if ('since' in opts && ts < opts.since) return cb();
        if ('until' in opts && ts > opts.until) return cb();

        // general string filters
        if (filter) {
          for (let k in filter) {
            if (!filter[k].includes(row[k])) return cb();
          }
        }

        // emit
        if (!limit || beforeLimit < limit) this.push(row);
        if (limit && ++beforeLimit === limit) readStream.destroy();
        cb();
      }),
    ].filter(Boolean)
  );
}
