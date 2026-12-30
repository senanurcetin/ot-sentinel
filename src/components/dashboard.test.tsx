import { act, fireEvent, render, screen } from '@testing-library/react';
import Dashboard from '@/components/dashboard';
import { generateThreatMitigationAlert } from '@/ai/flows/threat-mitigation-alert';
import type { Metrics } from '@/lib/types';

jest.mock('@/ai/flows/threat-mitigation-alert', () => ({
  generateThreatMitigationAlert: jest.fn(),
}));

const mockToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

const mockedAlert = generateThreatMitigationAlert as jest.Mock;

let tick = 0;
const sample = (over: Partial<Metrics> = {}): Metrics => ({
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
  metrics: { temp: 50, pressure: 1010, vibration: 0.05 },
  network_traffic: '10.0.0.5',
  traffic_volume: 100,
  status: 'SECURE',
  anomaly_score: 0.05,
  risk_score: 12,
  per_sensor_contributions: [
    { sensor: 'temp', z_score: 0.5, contribution_pct: 60, status: 'normal' },
    { sensor: 'pressure', z_score: 0.3, contribution_pct: 40, status: 'normal' },
  ],
  log_entry: 'Status check OK',
  ...over,
});

const critical = (): Metrics =>
  sample({
    status: 'CRITICAL',
    risk_score: 88,
    anomaly_score: 0.99,
    network_traffic: '203.0.113.45',
    metrics: { temp: 120, pressure: 1150, vibration: 1.5 },
    per_sensor_contributions: [
      { sensor: 'vibration', z_score: 60, contribution_pct: 70, status: 'critical' },
      { sensor: 'temp', z_score: 20, contribution_pct: 30, status: 'critical' },
    ],
    log_entry: 'ANOMALY DETECTED',
  });

/** Respond to GET /api/metrics with `next(attack)`, and to POST /api/feedback with 202. */
function mockFetch(next: (attack: boolean) => Metrics) {
  const fn = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return { ok: true, status: 202, json: async () => ({}) };
    const attack = new URL(url, 'http://localhost').searchParams.get('attack') === 'true';
    return { ok: true, status: 200, json: async () => next(attack) };
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

/**
 * Advance fake time one second at a time, each in its own `act`. React batches state updates until
 * `act` exits, so a single long `act` would hide timer-driven state (e.g. the alert cooldown) from
 * the polling callback that reads it through refs.
 */
const advance = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(Math.min(1000, ms - elapsed));
    });
  }
};

const metricsCalls = (fn: jest.Mock) =>
  fn.mock.calls.map(([url]) => url as string).filter((url) => url.startsWith('/api/metrics'));

beforeEach(() => {
  jest.useFakeTimers();
  tick = 0;
  mockToast.mockClear();
  mockedAlert.mockReset();
  mockedAlert.mockResolvedValue({ summary: 'Pump vibration is far outside baseline.', suggestedActions: ['Isolate the pump'] });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {}); // recharts: zero-size container in jsdom
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('Dashboard', () => {
  it('shows neutral loading states before the first sample, never a false alarm', () => {
    mockFetch(() => sample());
    render(<Dashboard />);
    expect(screen.getByText('UNKNOWN')).toBeInTheDocument();
    expect(screen.getByText('CONNECTING TO DEMO STREAM')).toBeInTheDocument();
    expect(screen.getByText('Waiting for first telemetry sample')).toBeInTheDocument();
    expect(screen.getByText('Topology status pending telemetry')).toBeInTheDocument();
    expect(screen.getByText('DETECTOR STATUS PENDING')).toBeInTheDocument();
    expect(screen.getByText('Conceptual OT route · illustrative, not discovered assets')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Scrollable illustrative network map' })).toBeInTheDocument();
    const topologySvg = screen.getByRole('img', { name: /Simulated Internet, firewall, gateway and two PLCs/ });
    expect(topologySvg).toBeInTheDocument();
    expect(topologySvg.querySelector('foreignObject')).toBeNull();
    expect(topologySvg.querySelectorAll('circle, rect, path').length).toBeGreaterThan(10);
    expect(screen.queryByText('Anomaly detected!')).not.toBeInTheDocument();
    expect(screen.getByText('UNKNOWN').className).toContain('text-muted-foreground');
    expect(screen.getByText('Waiting for temperature samples')).toBeInTheDocument();
    expect(screen.getByText('Waiting for network samples')).toBeInTheDocument();
  });

  it('renders the NEXUSENA visual identity with truthful demo provenance', () => {
    mockFetch(() => sample());
    render(<Dashboard />);
    expect(screen.getByText('NEXUSENA')).toBeInTheDocument();
    expect(screen.getByText('Industrial Security Overview')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'VIEW CASE STUDY →' })).toHaveAttribute('href', '/case-study');
    expect(screen.getByRole('link', { name: 'OFFLINE REPLAY →' })).toHaveAttribute('href', '/offline-replay');
    expect(screen.getByText('SIMULATED OT STREAM')).toBeInTheDocument();
    expect(screen.getByText('NOT PHYSICAL PLANT DATA')).toBeInTheDocument();
  });

  it('marks a failed stream unavailable rather than displaying stale SECURE metrics', async () => {
    const api = jest.fn(async () => { throw new Error('simulated demo outage'); });
    global.fetch = api as unknown as typeof fetch;
    render(<Dashboard />);
    await advance(1000);
    expect(screen.getByText('TELEMETRY INTERRUPTED')).toBeInTheDocument();
    expect(screen.getByText('Telemetry unavailable — verdict not current')).toBeInTheDocument();
    expect(screen.getByText('Historical Analytics')).toBeInTheDocument();
    expect(screen.getByText('Temperature telemetry unavailable')).toBeInTheDocument();
    expect(screen.getByText('Network telemetry unavailable')).toBeInTheDocument();
    expect(screen.queryByText('SECURE')).not.toBeInTheDocument();
    expect(screen.getByText('N/A')).toBeInTheDocument();
  });

  it('closes a stale critical alert on a subsequent telemetry disconnect', async () => {
    let calls = 0;
    const api = jest.fn(async () => {
      calls += 1;
      if (calls === 1) return { ok: true, json: async () => critical() };
      throw new Error('offline after threat');
    });
    global.fetch = api as unknown as typeof fetch;
    render(<Dashboard />);

    await advance(1000);
    expect(screen.getByText('88/100')).toBeInTheDocument();
    expect(screen.getByText('CRITICAL THREAT DETECTED')).toBeInTheDocument();

    await advance(1000);
    expect(screen.getByText('TELEMETRY INTERRUPTED')).toBeInTheDocument();
    expect(screen.getByText('N/A')).toBeInTheDocument();
    expect(screen.queryByText('88/100')).not.toBeInTheDocument();
    expect(screen.queryByText('CRITICAL THREAT DETECTED')).not.toBeInTheDocument();
  });

  it('does not overlap slow telemetry requests', async () => {
    let resolveFirst: ((value: { ok: boolean; json: () => Promise<Metrics> }) => void) | null = null;
    const pending = new Promise<{ ok: boolean; json: () => Promise<Metrics> }>((resolve) => {
      resolveFirst = resolve;
    });
    const api = jest.fn().mockImplementationOnce(() => pending)
      .mockImplementation(async () => ({ ok: true, json: async () => sample() }));
    global.fetch = api as unknown as typeof fetch;
    render(<Dashboard />);

    await advance(3000);
    expect(metricsCalls(api)).toHaveLength(1);

    await act(async () => {
      resolveFirst!({ ok: true, json: async () => sample() });
      await Promise.resolve();
    });
    await advance(1000);
    expect(metricsCalls(api)).toHaveLength(2);
  });

  it('discards a late nonattack response after attack simulation starts', async () => {
    let resolveOld: ((value: { ok: boolean; json: () => Promise<Metrics> }) => void) | null = null;
    const oldRequest = new Promise<{ ok: boolean; json: () => Promise<Metrics> }>((resolve) => {
      resolveOld = resolve;
    });
    const api = jest.fn((url: string) => url.includes('attack=false')
      ? oldRequest
      : Promise.resolve({ ok: true, json: async () => critical() }));
    global.fetch = api as unknown as typeof fetch;
    render(<Dashboard />);
    await advance(1000);
    fireEvent.click(screen.getByRole('switch', { name: 'Simulate Attack' }));
    await advance(1000);
    expect(screen.getByText('88/100')).toBeInTheDocument();
    await act(async () => {
      resolveOld!({ ok: true, json: async () => sample() });
      await Promise.resolve();
    });
    expect(screen.getByText('88/100')).toBeInTheDocument();
    expect(screen.queryByText('12/100')).not.toBeInTheDocument();
  });

  it('polls /api/metrics every second and shows the detector risk score', async () => {
    const fetchMock = mockFetch(() => sample());
    render(<Dashboard />);
    expect(screen.getByText('Risk Score')).toBeInTheDocument();
    expect(screen.getByText('N/A')).toBeInTheDocument();

    await advance(1000);
    expect(metricsCalls(fetchMock)).toEqual(['/api/metrics?attack=false']);
    expect(screen.getByText('12/100')).toBeInTheDocument();
    expect(screen.getByText('DEMO TELEMETRY CONNECTED')).toBeInTheDocument();
    expect(screen.getByText('Simulated telemetry · latest 60 monitoring samples')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for temperature samples')).not.toBeInTheDocument();
    expect(screen.queryByText('Waiting for network samples')).not.toBeInTheDocument();
    expect(screen.getAllByText('SECURE').length).toBeGreaterThan(0);

    await advance(2000);
    expect(metricsCalls(fetchMock)).toHaveLength(3);
  });

  it('shows the per-sensor explanation for the current sample', async () => {
    mockFetch(() => sample());
    render(<Dashboard />);
    await advance(1000);
    expect(screen.getByText(/Current risk score: 12\/100/)).toBeInTheDocument();
    expect(screen.getByText(/z = 0\.50/)).toBeInTheDocument();
  });

  it('closes a stale modal when the simulated operating mode changes', async () => {
    const fetchMock = mockFetch((attack) => attack ? sample() : critical());
    render(<Dashboard />);
    await advance(1000);
    expect(screen.getByText('CRITICAL THREAT DETECTED')).toBeInTheDocument();

    // The critical dialog marks background controls aria-hidden. Simulate an external mode change.
    fireEvent.click(screen.getByRole('switch', { name: 'Simulate Attack', hidden: true }));
    expect(screen.queryByText('CRITICAL THREAT DETECTED')).not.toBeInTheDocument();
    expect(screen.getByText('CONNECTING TO DEMO STREAM')).toBeInTheDocument();

    await advance(1000);
    expect(metricsCalls(fetchMock).at(-1)).toBe('/api/metrics?attack=true');
    expect(screen.getByText('12/100')).toBeInTheDocument();
    expect(screen.queryByText('CRITICAL THREAT DETECTED')).not.toBeInTheDocument();
  });

  it('switching on attack simulation toasts and requests attack data', async () => {
    const fetchMock = mockFetch((attack) => (attack ? critical() : sample()));
    render(<Dashboard />);
    await advance(1000);

    fireEvent.click(screen.getByRole('switch', { name: 'Simulate Attack' }));
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Attack Simulation Enabled', variant: 'destructive' })
    );
    await advance(1000);
    expect(metricsCalls(fetchMock).at(-1)).toBe('/api/metrics?attack=true');
  });

  it('opens the alert for a CRITICAL sample and sends the detector verdict to the AI', async () => {
    mockFetch(() => critical());
    render(<Dashboard />);
    await advance(1000);

    expect(screen.getByText('CRITICAL THREAT DETECTED')).toBeInTheDocument();
    expect(screen.getByText('Pump vibration is far outside baseline.')).toBeInTheDocument();
    expect(mockedAlert).toHaveBeenCalledTimes(1);
    expect(mockedAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'CRITICAL',
        risk_score: 88,
        per_sensor_contributions: expect.arrayContaining([
          expect.objectContaining({ sensor: 'vibration', status: 'critical' }),
        ]),
      })
    );
  });

  it('asks the AI once per alert even though telemetry keeps updating while it is pending', async () => {
    mockFetch(() => critical());
    mockedAlert.mockReturnValue(new Promise(() => {})); // never resolves: a slow model
    render(<Dashboard />);
    await advance(4000); // four more telemetry samples arrive while the dialog waits

    expect(mockedAlert).toHaveBeenCalledTimes(1);
  });

  it('counts the threat, honours the 5 s cooldown after dismissal, then alerts again', async () => {
    const fetchMock = mockFetch(() => critical());
    render(<Dashboard />);
    await advance(1000);
    expect(screen.getByText('Critical events in this session').previousSibling).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Confirm threat & close' }));
    // verdict is sent to the feedback endpoint
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('/api/feedback');
    expect(JSON.parse(post?.[1]?.body as string)).toMatchObject({ verdict: 'confirmed_threat' });

    await advance(4000); // 4 s after dismissal: still within the 5 s cooldown, telemetry stays CRITICAL
    expect(screen.queryByText('CRITICAL THREAT DETECTED')).not.toBeInTheDocument();

    await advance(2000); // 6 s after dismissal: cooldown over, next sample re-alerts
    expect(screen.getByText('CRITICAL THREAT DETECTED')).toBeInTheDocument();
    expect(screen.getByText('Critical events in this session').previousSibling).toHaveTextContent('2');
  });

  it('resets the threat counter when attack simulation is switched off', async () => {
    mockFetch((attack) => (attack ? critical() : sample()));
    render(<Dashboard />);
    await advance(1000);
    fireEvent.click(screen.getByRole('switch', { name: 'Simulate Attack' }));
    await advance(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as false alarm' }));
    expect(screen.getByText('Critical events in this session').previousSibling).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('switch', { name: 'Simulate Attack' }));
    expect(screen.getByText('Critical events in this session').previousSibling).toHaveTextContent('0');
  });

  it('keeps at most 100 audit log entries', async () => {
    const fetchMock = mockFetch(() => sample());
    render(<Dashboard />);
    // Polling permits only one in-flight request. Async timer advancement
    // flushes promise continuations between ticks, unlike the synchronous
    // advancement which misleadingly observes just the first pending fetch.
    // Keep the 105 React state updates batched in one act.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(105_000);
    });
    expect(metricsCalls(fetchMock)).toHaveLength(105);
    expect(screen.getByText('Showing last 100 events')).toBeInTheDocument();
  });

  it('survives a failing metrics request and recovers on the next tick', async () => {
    const normalFetch = mockFetch(() => sample());
    let metricCalls = 0;
    // Other dashboard components fetch their own endpoints during mount.
    // Only the first *metrics* request should fail, independent of ordering.
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/metrics') && metricCalls++ === 0) {
        throw new Error('network down');
      }
      return normalFetch(url, init);
    }) as unknown as typeof fetch;
    render(<Dashboard />);
    await advance(1000);
    expect(metricCalls).toBe(1);
    expect(screen.getByText('N/A')).toBeInTheDocument();
    await advance(1000);
    expect(metricCalls).toBe(2);
    expect(screen.getByText('12/100')).toBeInTheDocument();
  });
});
