import type { VibrationSeries } from './log.ts';
import type { TimeWindow } from './tracking.ts';

export function summarizeClipping(
  series: Pick<VibrationSeries, 'time' | 'clip'>,
  interval?: TimeWindow,
) {
  const readings = series.time.map((time, index) => ({ time, count: series.clip[index] }))
    .sort((a, b) => a.time - b.time);
  let increase = 0;
  let comparisons = 0;
  let resets = 0;

  for (let index = 1; index < readings.length; index++) {
    const previous = readings[index - 1];
    const current = readings[index];

    // Attribute a change to the later sample, even if its baseline precedes the interval.
    if (interval && (current.time < interval[0] || current.time > interval[1])) {
      continue;
    }
    if (current.count < previous.count) {
      // A decrease starts a new baseline. The true increase across this pair is unknown.
      resets++;
      continue;
    }
    comparisons++;
    increase += current.count - previous.count;
  }

  return { increase: comparisons ? increase : null, comparisons, resets };
}
