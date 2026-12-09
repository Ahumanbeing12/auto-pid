import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import * as Plotly from 'plotly.js-basic-dist-min';
import type { PlotData } from 'plotly.js';
import { axes, gainNames, maxUploadBytes, type Axis, type GainHistory, type LogData, type RateSeries, type VibrationSeries } from './log';
import { gainAt } from './gains';
import { summarizeClipping } from './clipping';
import { summarizeTracking, trackingErrors, type TimeWindow } from './tracking';
import './style.css';

const signalLabels = {
  target: 'Target',
  actual: 'Actual',
  error: 'Tracking error',
  vibration: 'Vibration',
};

type Signal = keyof typeof signalLabels;
type Visibility = Record<Signal, boolean>;
const signals: Signal[] = ['target', 'actual', 'error', 'vibration'];
const vibrationAxes = [
  { key: 'x', label: 'X', color: '#7357aa' },
  { key: 'y', label: 'Y', color: '#008394' },
  { key: 'z', label: 'Z', color: '#b64868' },
] as const;
const imuDashes = ['solid', 'dash', 'dot', 'dashdot'] as const;

function RatePlot({ series, errors, vibration, visibility, interval }: {
  series: RateSeries;
  errors: (number | null)[];
  vibration: VibrationSeries[];
  visibility: Visibility;
  interval?: TimeWindow;
}) {
  const chart = useRef<HTMLDivElement>(null);
  const showRate = visibility.target || visibility.actual || visibility.error;
  const showVibration = visibility.vibration && vibration.length > 0;
  const split = showRate && showVibration;

  useEffect(() => {
    const element = chart.current!;
    return () => { Plotly.purge(element); };
  }, []);

  useEffect(() => {
    const element = chart.current!;
    const rates = [
      { key: 'target', values: series.target, color: '#2263ce', dash: 'solid' },
      { key: 'actual', values: series.actual, color: '#ae491b', dash: 'solid' },
      { key: 'error', values: errors, color: '#18724b', dash: 'dash' },
    ] as const;
    const traces: Partial<PlotData>[] = rates.filter(({ key }) => visibility[key])
      .map(({ key, values, color, dash }) => ({
        x: series.time, y: values, name: signalLabels[key], type: 'scatter',
        mode: series.time.length === 1 ? 'markers' : 'lines',
        line: { color, width: 2, dash }, showlegend: false,
      }));

    if (showVibration) {
      for (const [index, imu] of vibration.entries()) {
        for (const { key, label, color } of vibrationAxes) {
          traces.push({
            x: imu.time, y: imu[key], yaxis: 'y2', name: `IMU ${imu.imu} ${label}`,
            type: 'scatter', mode: imu.time.length === 1 ? 'markers' : 'lines',
            line: { color, width: 2, dash: imuDashes[index % imuDashes.length] },
          });
        }
      }
    }

    // Both panels use one time axis, so chart zoom stays aligned.
    void Plotly.react(element, traces, {
      xaxis: {
        title: { text: 'Time since startup (s)' }, gridcolor: '#e7edf4',
        range: interval, anchor: 'free', position: 0,
        uirevision: interval?.join(':') ?? 'full',
      },
      yaxis: showRate ? {
        title: { text: 'Angular rate (°/s)' }, gridcolor: '#e7edf4',
        domain: split ? [0.56, 1] : [0, 1],
      } : { visible: false },
      yaxis2: showVibration ? {
        title: { text: 'Vibration (m/s²)' }, gridcolor: '#e7edf4',
        domain: split ? [0, 0.46] : [0, 1],
      } : { visible: false },
      showlegend: showVibration,
      legend: { orientation: 'h', y: 1.12 },
      hovermode: 'x unified',
      dragmode: 'zoom',
      margin: { l: 76, r: 24, t: 38, b: 64 },
      font: { family: 'system-ui, sans-serif', size: 13, color: '#27364a' },
    }, { responsive: true, displaylogo: false });
  }, [series, errors, vibration, visibility, interval, showRate, showVibration, split]);

  return <div ref={chart} className={split ? 'plot plot-stacked' : 'plot'} aria-label="Flight signals over time" />;
}

function GainTable({ history, start, end }: { history: GainHistory; start: number; end: number }) {
  const logged = gainNames.filter((name) => history[name]?.length);
  return <section className="gain-panel" aria-label="Logged rate gains">
    <h2>Logged rate gains</h2>
    {logged.length === 0 ? <p>No rate gains recorded for this axis.</p> :
      <table>
        <thead><tr><th scope="col">Gain</th><th scope="col">At interval start</th><th scope="col">Logged in interval</th></tr></thead>
        <tbody>
          {logged.map((name) => {
            const entries = history[name] ?? [];
            const startValue = gainAt(entries, start);
            const changes = entries.filter(({ time }) => time >= start && time <= end);
            return <tr key={name}>
              <th scope="row">{name}</th>
              <td>{startValue === null ? '—' : formatGain(startValue)}</td>
              <td>{changes.length === 0 ? '—' : changes.map(({ time, value }, index) =>
                <div key={index}>{time.toFixed(6)} s · {formatGain(value)}</div>)}</td>
            </tr>;
          })}
        </tbody>
      </table>}
  </section>;
}

function formatGain(value: number) {
  return Number(value.toPrecision(6)).toString();
}

function ClippingTable({ vibration, interval }: { vibration: VibrationSeries[]; interval?: TimeWindow }) {
  return <section className="gain-panel" aria-label="Accelerometer clipping">
    <h2>Accelerometer clipping</h2>
    <table>
      <thead><tr><th scope="col">IMU</th><th scope="col">Observed increase</th><th scope="col">Counter drops</th></tr></thead>
      <tbody>
        {vibration.map((series) => {
          const { increase, resets } = summarizeClipping(series, interval);
          return <tr key={series.imu}>
            <th scope="row">{series.imu}</th>
            <td>{increase === null ? 'Insufficient samples' : increase.toLocaleString()}</td>
            <td>{resets.toLocaleString()}</td>
          </tr>;
        })}
      </tbody>
    </table>
  </section>;
}

function RateReview({ series, gains, vibration, visibility, onToggle }: {
  series: RateSeries;
  gains: GainHistory;
  vibration: VibrationSeries[];
  visibility: Visibility;
  onToggle: (signal: Signal, checked: boolean) => void;
}) {
  const [interval, setInterval] = useState<TimeWindow>();
  const [message, setMessage] = useState('');
  const errors = useMemo(() => trackingErrors(series), [series]);
  const summary = useMemo(() => summarizeTracking(series.time, errors, interval), [series, errors, interval]);
  const start = series.time.reduce((earliest, time) => Math.min(earliest, time), Infinity);
  const end = series.time.reduce((latest, time) => Math.max(latest, time), -Infinity);

  function applyInterval(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); // Apply the window without navigating away from the log.
    const form = new FormData(event.currentTarget);
    const from = Number(form.get('start'));
    const to = Number(form.get('end'));
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < start || to > end || from >= to) {
      setMessage('Choose a start before the end, within the logged time range.');
      return;
    }
    setMessage('');
    setInterval([from, to]);
  }

  function formatRate(rate: number | null) {
    return rate === null ? '—' : `${rate.toFixed(2)} °/s`;
  }

  return <>
    <form className="interval-controls" onSubmit={applyInterval} onReset={() => {
      setInterval(undefined);
      setMessage('');
    }}>
      <label>Start (s)<input type="number" name="start" step="any" defaultValue={start} required /></label>
      <label>End (s)<input type="number" name="end" step="any" defaultValue={end} required /></label>
      <button type="submit" disabled={start >= end}>Apply interval</button>
      <button type="reset">Clear interval</button>
    </form>
    {message && <p className="message warning" role="alert">{message}</p>}
    <dl className="tracking-summary" aria-label="Tracking summary">
      <div><dt>Valid samples</dt><dd>{summary.count.toLocaleString()}</dd></div>
      <div><dt>RMS error</dt><dd>{formatRate(summary.rms)}</dd></div>
      <div><dt>Peak absolute error</dt><dd>{formatRate(summary.peak)}</dd></div>
    </dl>
    <div className="signal-controls" role="group" aria-label="Visible plot signals">
      {signals.map((signal) => <label key={signal}>
        <input type="checkbox"
          checked={visibility[signal] && (signal !== 'vibration' || vibration.length > 0)}
          disabled={signal === 'vibration' && vibration.length === 0}
          onChange={(event) => onToggle(signal, event.currentTarget.checked)}
        />
        {signalLabels[signal]}
      </label>)}
      {vibration.length === 0 && <span>No supported VIBE samples</span>}
    </div>
    {visibility.target || visibility.actual || visibility.error || (visibility.vibration && vibration.length > 0)
      ? <RatePlot series={series} errors={errors} vibration={vibration} visibility={visibility} interval={interval} />
      : <p className="message">Select a signal to plot.</p>}
    {visibility.vibration && vibration.length > 0 && <ClippingTable vibration={vibration} interval={interval} />}
    <GainTable history={gains} start={interval?.[0] ?? start} end={interval?.[1] ?? end} />
  </>;
}

function App() {
  const [log, setLog] = useState<LogData>();
  const [filename, setFilename] = useState('');
  const [axis, setAxis] = useState<Axis>('roll');
  const [visibility, setVisibility] = useState<Visibility>({
    target: true, actual: true, error: true, vibration: false,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function openLog(file: File) {
    setFilename(file.name);
    setLog(undefined);
    setError('');
    if (file.size > maxUploadBytes) {
      setError('Choose a log under 128 MiB.');
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/api/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      });
      const result: LogData | { error: string } = await response.json();
      if ('error' in result) throw new Error(result.error);
      if (!response.ok) throw new Error('The log could not be opened.');
      const firstAvailable = axes.find((name) => result.series[name]);
      if (!firstAvailable) throw new Error('No rate samples were found.');
      setAxis(firstAvailable);
      setLog(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not read the log.');
    } finally {
      setLoading(false);
    }
  }

  const series = log?.series[axis];
  return (
    <main>
      <header>
        <h1>PID Tuner</h1>
        <p>Review target and actual rate from an ArduCopter flight log.</p>
      </header>

      <section className="workspace" aria-label="Flight log">
        <div className="toolbar">
          <label className="file-button">
            <input type="file" accept=".bin" disabled={loading} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void openLog(file);
            }} />
            Open log
          </label>
          <span className="filename">{filename || 'Choose a DataFlash .BIN file'}</span>
        </div>

        {loading && <p className="message" role="status">Reading flight log…</p>}
        {error && <p className="message warning" role="alert">{error}</p>}
        {log?.warnings.map((warning) => <p className="message warning" key={warning}>{warning}</p>)}
        {log && series && <section aria-label="Rate plot">
          <div className="plot-header">
            <div className="axes" role="group" aria-label="Rate axis">
              {axes.map((name) => <button key={name} disabled={!log?.series[name]}
                aria-pressed={name === axis} onClick={() => setAxis(name)}>{name}</button>)}
            </div>
            <span>{series.source} · {series.time.length.toLocaleString()} samples</span>
          </div>
          <RateReview key={axis} series={series} gains={log.gains[axis]} vibration={log.vibration}
            visibility={visibility} onToggle={(signal, checked) =>
              setVisibility((previous) => ({ ...previous, [signal]: checked }))} />
        </section>}
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
