import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { summarizeTracking, trackingErrors } from '../web/src/tracking.ts';
import { summarizeClipping } from '../web/src/clipping.ts';

const resolveWebPackage = createRequire(new URL('../web/package.json', import.meta.url));
const { preview } = await import(pathToFileURL(resolveWebPackage.resolve('vite')).href);
const axes = ['roll', 'pitch', 'yaw'];

const trackingFixture = {
  source: 'PIDR',
  time: [1, 2, 3, 4, 5],
  target: [1, 0, 0, null, 5],
  actual: [1, 3, 4, 1, 5],
};
const errors = trackingErrors(trackingFixture);
assert.deepEqual(errors, [0, -3, -4, null, 0]);
const selected = summarizeTracking(trackingFixture.time, errors, [2, 4]);
assert.equal(selected.count, 2);
assert.equal(selected.rms, Math.sqrt(25 / 2));
const empty = summarizeTracking(trackingFixture.time, errors, [6, 7]);
assert.equal(empty.count, 0);
assert.equal(empty.rms, null);
console.log('Tracking interval checks passed.');

assert.deepEqual(summarizeClipping({ time: [1, 2, 3], clip: [20, 23, 23] }, [2, 3]),
  { increase: 3, comparisons: 2, resets: 0 });
assert.deepEqual(summarizeClipping({ time: [1, 2], clip: [9, 9] }),
  { increase: 0, comparisons: 1, resets: 0 });
assert.deepEqual(summarizeClipping({ time: [1], clip: [9] }),
  { increase: null, comparisons: 0, resets: 0 });
// Exercise: add a case where the counter drops and then starts increasing again.
console.log('Clipping interval checks passed.');

function format(id, name, columns, floatCount, textWidth = 0) {
  // FMT has a fixed 89-byte layout. PARM also stores a 16-byte parameter name.
  const record = Buffer.alloc(89);
  record.set([0xa3, 0x95, 0x80, id, 3 + 8 + textWidth + 4 * floatCount]);
  record.write(name, 5, 4);
  record.write('Q' + (textWidth ? 'N' : '') + 'f'.repeat(floatCount), 9, 16);
  record.write(columns, 25, 64);
  return record;
}

function sample(id, time, values, name) {
  const textWidth = name ? 16 : 0;
  const record = Buffer.alloc(3 + 8 + textWidth + 4 * values.length);
  record.set([0xa3, 0x95, id]);
  record.writeBigUInt64LE(BigInt(time), 3);
  if (name) record.write(name, 11, textWidth);
  values.forEach((value, index) => record.writeFloatLE(value, 11 + textWidth + 4 * index));
  return record;
}

function vibe(time, imu, clip) {
  const record = Buffer.alloc(28);
  record.set([0xa3, 0x95, 20]);
  record.writeBigUInt64LE(BigInt(time), 3);
  record.writeUInt8(imu, 11);
  record.writeFloatLE(1.5, 12);
  record.writeFloatLE(2.5, 16);
  record.writeFloatLE(3.5, 20);
  record.writeUInt32LE(clip, 24);
  return record;
}

function cli(command, path) {
  const result = spawnSync('./build/pid-tuner', [command, path], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

async function post(url, body) {
  return fetch(new URL('api/log', url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
    signal: AbortSignal.timeout(70_000),
  });
}

function compareExports(path) {
  const combined = cli('all', path);
  assert.equal(combined.status, 0, combined.stderr);
  const [header, ...rows] = combined.stdout.trimEnd().split('\n');
  assert.equal(header, 'Axis,TimeUS,Target,Actual,Err,P,I,D,FF,DFF');

  for (const axis of axes) {
    const individual = cli(axis, path);
    const prefix = axis + ',';
    const expected = rows.filter((row) => row.startsWith(prefix))
      .map((row) => row.slice(prefix.length));
    if (expected.length) {
      assert.equal(individual.status, 0, individual.stderr);
      assert.deepEqual(individual.stdout.trimEnd().split('\n'), [header.slice(5), ...expected]);
    } else {
      assert.equal(individual.status, 1, individual.stderr);
    }
  }
  return combined;
}

const directory = await mkdtemp(join(tmpdir(), 'pid-tuner-test-'));
let server;
try {
  const fixture = join(directory, 'flight.BIN');
  const invalid = join(directory, 'invalid.BIN');
  const malformed = Buffer.from('bad');
  const truncated = sample(18, 3_000_000, [1, 2]).subarray(0, 5);
  const vibeFormat = format(20, 'VIBE', 'TimeUS,IMU,VibeX,VibeY,VibeZ,Clip', 3);
  vibeFormat[4] = 28;
  vibeFormat.fill(0, 9, 25);
  vibeFormat.write('QBfffI', 9);
  const log = Buffer.concat([
    format(17, 'RATE', 'TimeUS,RDes,R,PDes,P,YDes,Y', 6),
    format(18, 'PIDP', 'TimeUS,Tar,Act,Err,P,I,D,FF,DFF', 8),
    format(19, 'PARM', 'TimeUS,Name,Value,Default', 2, 16),
    vibeFormat,
    sample(19, 1_250_000, [0.25, 0.125], 'ATC_RAT_RLL_P'),
    sample(19, 750_000, [0.125, 0.25], 'ATC_RAT_RLL_P'),
    sample(19, 1_500_000, [0.25, 0.125], 'ATC_RAT_RLL_P'),
    sample(19, 900_000, [0, 1], 'ATC_RAT_YAW_D_FF'),
    sample(19, 950_000, [1, 2], 'ATC_RAT_RLL_FLTD'),
    sample(17, 1_000_000, [1, 0.5, 2, 3, 4, 5]),
    vibe(1_250_000, 1, 65_537),
    vibe(1_250_000, 0, 0),
    vibe(1_500_000, 1, 65_539),
    sample(18, 2_000_000, [0.5, 0.25, 0.25, 0.125, 0, 0, 0, 0]),
    truncated,
  ]);
  await writeFile(fixture, log);
  await writeFile(invalid, malformed);

  const inspected = cli('inspect', fixture);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.equal(inspected.stdout, 'FMT\t4\nPARM\t5\nPIDP\t1\nRATE\t1\nVIBE\t3\n');
  const vibration = cli('vibration', fixture);
  assert.equal(vibration.status, 0, vibration.stderr);
  assert.equal(vibration.stdout, [
    'TimeUS,IMU,VibeX,VibeY,VibeZ,Clip',
    '1250000,1,1.5,2.5,3.5,65537', '1250000,0,1.5,2.5,3.5,0',
    '1500000,1,1.5,2.5,3.5,65539', '',
  ].join('\n'));
  const gains = cli('gains', fixture);
  assert.equal(gains.status, 0, gains.stderr);
  assert.equal(gains.stdout, [
    'TimeUS,Name,Value', '1250000,ATC_RAT_RLL_P,0.25', '750000,ATC_RAT_RLL_P,0.125',
    '1500000,ATC_RAT_RLL_P,0.25', '900000,ATC_RAT_YAW_D_FF,0', '',
  ].join('\n'));
  const combined = compareExports(fixture);
  assert.deepEqual(combined.stdout.trimEnd().split('\n').slice(1), [
    'roll,1000000,1,0.5,,,,,,',
    'yaw,1000000,4,5,,,,,,',
    'pitch,2000000,0.5,0.25,0.25,0.125,0,0,0,0',
  ]);
  assert.match(combined.stderr, /incomplete final record/);
  const badCli = cli('inspect', invalid);
  assert.equal(badCli.status, 1, badCli.stderr);
  assert.match(badCli.stderr, /Invalid DataFlash header/);
  console.log('CLI checks passed.');

  // Launch the built app on an OS-assigned loopback port to avoid port conflicts.
  server = await preview({ root: 'web', preview: { host: '127.0.0.1', port: 0 } });
  const { port } = server.httpServer.address();
  const url = 'http://127.0.0.1:' + port + '/';
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<title>PID Tuner<\/title>/);
  const bundle = html.match(/<script[^>]*src="([^"]+)"/);
  assert.ok(bundle, 'Expected a built script in the page');
  const asset = await fetch(new URL(bundle[1], url));
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /javascript/);
  await asset.body.cancel();

  const valid = await post(url, log);
  assert.equal(valid.status, 200);
  const data = await valid.json();
  const degrees = 180 / Math.PI;
  assert.deepEqual(data.series, {
    roll: { source: 'RATE', time: [1], target: [degrees], actual: [0.5 * degrees] },
    pitch: { source: 'PIDP', time: [2], target: [0.5 * degrees], actual: [0.25 * degrees] },
    yaw: { source: 'RATE', time: [1], target: [4 * degrees], actual: [5 * degrees] },
  });
  assert.match(data.warnings.join('\n'), /incomplete final record/);
  assert.deepEqual(data.gains, {
    roll: { P: [{ time: 0.75, value: 0.125 }, { time: 1.25, value: 0.25 }] },
    pitch: {},
    yaw: { D_FF: [{ time: 0.9, value: 0 }] },
  });
  assert.deepEqual(data.vibration, [
    { imu: 0, time: [1.25], x: [1.5], y: [2.5], z: [3.5], clip: [0] },
    { imu: 1, time: [1.25, 1.5], x: [1.5, 1.5], y: [2.5, 2.5], z: [3.5, 3.5], clip: [65_537, 65_539] },
  ]);
  const bad = await post(url, malformed);
  assert.equal(bad.status, 422);
  assert.match((await bad.json()).error, /Invalid DataFlash header/);
  console.log('Built page and API checks passed.');

  if (process.argv[2]) {
    const result = compareExports(process.argv[2]);
    const sampleCounts = {};
    for (const row of result.stdout.trimEnd().split('\n').slice(1)) {
      const axis = row.slice(0, row.indexOf(','));
      sampleCounts[axis] = (sampleCounts[axis] ?? 0) + 1;
    }
    const response = await post(url, await readFile(process.argv[2]));
    if (!response.ok) {
      assert.fail('Real log upload failed: ' + await response.text());
    }
    const uploaded = await response.json();
    assert.deepEqual(Object.fromEntries(Object.entries(uploaded.series).map(
      ([axis, series]) => [axis, series.time.length],
    )), sampleCounts);
    const vibration = cli('vibration', process.argv[2]);
    assert.equal(vibration.status, 0, vibration.stderr);
    assert.equal(uploaded.vibration.reduce((count, imu) => count + imu.time.length, 0),
      vibration.stdout.trimEnd().split('\n').length - 1);
    console.log('Real log CLI and API checks passed.');
  }
} finally {
  try {
    await server?.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
