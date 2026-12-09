export const axes = ['roll', 'pitch', 'yaw'] as const;

export type Axis = (typeof axes)[number];

export const gainNames = ['P', 'I', 'D', 'FF', 'D_FF'] as const;
export type GainName = (typeof gainNames)[number];

export interface GainEntry {
  time: number;
  value: number;
}

export type GainHistory = Partial<Record<GainName, GainEntry[]>>;

export interface RateSeries {
  source: string;
  time: number[];
  target: (number | null)[];
  actual: (number | null)[];
}

export interface LogData {
  series: Partial<Record<Axis, RateSeries>>;
  gains: Record<Axis, GainHistory>;
  vibration: VibrationSeries[];
  warnings: string[];
}

export interface VibrationSeries {
  imu: number;
  time: number[];
  x: (number | null)[];
  y: (number | null)[];
  z: (number | null)[];
  clip: number[];
}

export const maxUploadBytes = 128 * 1024 * 1024;
