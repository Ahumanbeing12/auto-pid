import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Connect, Plugin } from 'vite';
import { axes, gainNames, maxUploadBytes, type LogData, type VibrationSeries } from './src/log.ts';

const executable = fileURLToPath(new URL('../build/pid-tuner', import.meta.url));
const run = promisify(execFile);
const radiansToDegrees = 180 / Math.PI;

function decodeCsv(csv: string, diagnostics: string): Pick<LogData, 'series' | 'warnings'> {
  const series: LogData['series'] = {};
  const warnings: string[] = [];
  for (const line of diagnostics.trim().split('\n').filter(Boolean)) {
    const source = /^Source for (roll|pitch|yaw): (PID[RPY]|RATE)$/.exec(line);
    const axis = axes.find((name) => name === source?.[1]);
    if (axis && source) {
      series[axis] = { source: source[2], time: [], target: [], actual: [] };
    } else {
      warnings.push(line);
    }
  }

  // The CLI's fields are numeric or fixed axis names, so they need no CSV quoting.
  const [header, ...rows] = csv.trimEnd().split('\n');
  if (header !== 'Axis,TimeUS,Target,Actual,Err,P,I,D,FF,DFF') {
    throw new Error('The decoder returned an unexpected CSV format. Rebuild the C++ CLI.');
  }
  for (const row of rows) {
    const [name, timestamp, target, actual] = row.split(',');
    const axis = axes.find((candidate) => candidate === name);
    const values = axis && series[axis];
    if (!values || !Number.isFinite(Number(timestamp))) {
      throw new Error('The decoder returned an invalid sample.');
    }
    values.time.push(Number(timestamp) / 1_000_000);
    values.target.push(rateInDegrees(target));
    values.actual.push(rateInDegrees(actual));
  }
  return { series, warnings };
}

function decodeGains(csv: string): LogData['gains'] {
  const [header, ...rows] = csv.trimEnd().split('\n');
  if (header !== 'TimeUS,Name,Value') {
    throw new Error('The decoder returned an unexpected gain CSV format.');
  }

  const history: LogData['gains'] = { roll: {}, pitch: {}, yaw: {} };
  const parameterAxes = { RLL: 'roll', PIT: 'pitch', YAW: 'yaw' } as const;
  for (const row of rows) {
    const [timestamp, parameter, raw] = row.split(',');
    const match = /^ATC_RAT_(RLL|PIT|YAW)_(.+)$/.exec(parameter);
    const gain = gainNames.find((name) => name === match?.[2]);
    const time = Number(timestamp) / 1_000_000;
    const value = Number(raw);
    if (!match || !gain || !Number.isFinite(time) || !Number.isFinite(value)) {
      throw new Error('The decoder returned an invalid gain record.');
    }
    const axis = parameterAxes[match[1] as keyof typeof parameterAxes];
    (history[axis][gain] ??= []).push({ time, value });
  }
  for (const axis of axes) {
    for (const gain of gainNames) {
      const entries = history[axis][gain];
      if (entries) {
        entries.sort((a, b) => a.time - b.time);
        // Repeated snapshots of the same value do not represent a gain change.
        history[axis][gain] = entries.filter((entry, index) =>
          index === 0 || entry.value !== entries[index - 1].value);
      }
    }
  }
  return history;
}

function rateInDegrees(value: string) {
  const rate = Number(value) * radiansToDegrees;
  return Number.isFinite(rate) ? rate : null;
}

function decodeVibration(csv: string): VibrationSeries[] {
  const [header, ...rows] = csv.trimEnd().split('\n');
  if (header !== 'TimeUS,IMU,VibeX,VibeY,VibeZ,Clip') {
    throw new Error('The decoder returned an unexpected vibration CSV format.');
  }
  const byImu = new Map<number, VibrationSeries>();
  for (const row of rows) {
    const [timestamp, imu, x, y, z, clip] = row.split(',').map(Number);
    if (!Number.isFinite(timestamp) || !Number.isInteger(imu) || !Number.isInteger(clip)) {
      throw new Error('The decoder returned an invalid vibration record.');
    }
    let series = byImu.get(imu);
    if (!series) {
      series = { imu, time: [], x: [], y: [], z: [], clip: [] };
      byImu.set(imu, series);
    }
    series.time.push(timestamp / 1_000_000);
    series.x.push(Number.isFinite(x) ? x : null);
    series.y.push(Number.isFinite(y) ? y : null);
    series.z.push(Number.isFinite(z) ? z : null);
    series.clip.push(clip);
  }
  return [...byImu.values()].sort((a, b) => a.imu - b.imu);
}

class UploadTooLarge extends Error {}

const analyze: Connect.NextHandleFunction = async (request, response) => {
  function send(status: number, body: LogData | { error: string }) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  }

  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    send(405, { error: 'Use POST to open a log.' });
    return;
  }
  if (request.headers['content-type'] !== 'application/octet-stream') {
    send(415, { error: 'Send the binary log as application/octet-stream.' });
    return;
  }
  if (Number(request.headers['content-length']) > maxUploadBytes) {
    send(413, { error: 'Choose a log under 128 MiB.' });
    return;
  }

  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'pid-tuner-'));
    const file = join(directory, 'upload.BIN');
    let bytes = 0;
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        done(bytes > maxUploadBytes ? new UploadTooLarge() : null, chunk);
      },
    });
    // Keep the request socket out of pipeline so an oversized stream can receive a 413.
    request.once('error', (error) => limit.destroy(error));
    const saved = pipeline(limit, createWriteStream(file));
    request.pipe(limit);
    await saved;
    const decoderLimits = {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    };
    const { stdout, stderr } = await run(executable, ['all', file], decoderLimits);
    const parameters = await run(executable, ['gains', file], decoderLimits);
    const vibration = await run(executable, ['vibration', file], decoderLimits);
    const { series, warnings } = decodeCsv(stdout, stderr);
    send(200, {
      series,
      gains: decodeGains(parameters.stdout),
      vibration: decodeVibration(vibration.stdout),
      warnings: [...new Set([...warnings, ...vibration.stderr.trim().split('\n').filter(Boolean)])],
    });
  } catch (error) {
    request.resume();
    const failure = error as Error & { code?: string | number; stderr?: string; killed?: boolean };
    if (error instanceof UploadTooLarge) {
      send(413, { error: 'Choose a log under 128 MiB.' });
    } else if (failure.code === 'ENOENT') {
      send(500, { error: 'Build the C++ CLI with CMake before opening a log.' });
    } else if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || failure.killed) {
      send(422, { error: 'The log exceeded the decoder time or output limit.' });
    } else {
      send(failure.stderr ? 422 : 500, { error: failure.stderr?.trim() || failure.message });
    }
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
};

export function logApi(): Plugin {
  return {
    name: 'local-log-api',
    configureServer(server) {
      server.middlewares.use('/api/log', analyze);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/log', analyze);
    },
  };
}
