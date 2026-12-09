import type { RateSeries } from './log.ts';

export type TimeWindow = [start: number, end: number];

export function trackingErrors(series: RateSeries) {
  return series.target.map((target, index) => {
    const actual = series.actual[index];
    return typeof target === 'number' && typeof actual === 'number'
      ? target - actual
      : null;
  });
}

export function summarizeTracking(
  time: number[],
  errors: (number | null)[],
  window?: TimeWindow,
) {
  const valid: number[] = [];
  let squaredSum = 0;
  for (let index = 0; index < time.length; index++) {
    const timestamp = time[index];
    const error = errors[index];
    if (window && (timestamp < window[0] || timestamp > window[1])) {
      continue;
    }
    if (typeof error !== 'number' || !Number.isFinite(error)) {
      continue;
    }
    valid.push(error);
    squaredSum += error ** 2;
  }

  return {
    count: valid.length,
    rms: valid.length ? Math.sqrt(squaredSum / valid.length) : null,
    peak: peakAbsoluteError(valid),
  };
}

// Exercise: return the largest absolute error, or null if there are no errors.
export function peakAbsoluteError(errors: number[]): number | null {
  if(errors.length === 0) return null;

  let largest = 0;
  for(let i = 0;i<errors.length;i++){
    if(Math.abs(errors[i]) > largest){
      largest = Math.abs(errors[i]);
    }
  }

  return largest;
}
