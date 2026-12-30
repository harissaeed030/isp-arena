import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
const post = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: (...a) => post(...a) },
  money: (n) => `Rs ${Number(n).toLocaleString('en-PK')}`,
  num: (n) => Number(n).toLocaleString('en-PK'),
  fmtDateTime: (d) => `DT ${d}`,
}));

const authState = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { role: authState.role, name: 'Test User' } }) }));

import DigitalTwin from './DigitalTwin';

const STATE = {
  generatedAt: '2026-12-28T10:00:00.000Z',
  live: false,
  provenance: {
    dataMode: 'simulated',
    liveTelemetry: false,
    executesCommands: false,
    derivedFrom: 'recorded database snapshot entered by staff',
    recorded: ['customers, plans, nodes, OLTs and ONUs as stored in this instance'],
    notRecorded: ['device reachability, optical signal levels and live OLT/ONU state (never polled)'],
    note: 'Simulation only — no command is sent to any router, OLT or ONU, and no record is changed.',
  },
  olts: [
    { id: 'olt_1', name: 'Gulshan OLT', vendor: 'huawei', host: '10.0.0.2', ponPorts: 8, live: true },
    { id: 'olt_2', name: 'Clifton OLT', vendor: 'zte', host: '10.0.0.3', ponPorts: 4, live: false },
  ],
  onus: [
    { id: 'onu_1', serial: 'ONU-1', oltId: 'olt_1', customerId: 'cus_1', status: 'online', optical: null },
    { id: 'onu_2', serial: 'ONU-2', oltId: 'olt_2', customerId: null, status: 'offline', optical: null },
  ],
  customers: [
    { id: 'cus_1', name: 'Ayesha Khan', status: 'active', mrr: 2500 },
    { id: 'cus_2', name: 'Bilal Ahmed', status: 'suspended', mrr: 3000 },
  ],
  edges: [],
  coverage: {
    customersWithoutOnu: 1,
    onusWithoutOlt: 0,
    nodeDependencyData: false,
    note: 'Node-level subscriber dependencies are not recorded in the current data model; simulations never invent them.',
  },
};

const SIMULATION = {
  simulation: 'olt_failure',
  readOnly: true,
  olt: { id: 'olt_1', name: 'Gulshan OLT' },
  impacted: { onus: 1, customers: [{ id: 'cus_1', name: 'Ayesha Khan', status: 'active' }] },
  revenueAtRisk: 2500,
  recovery: null,
  provenance: STATE.provenance,
  assumptions: ['every ONU recorded against this OLT loses service at once'],
  limitations: ['No live optical telemetry is available.'],
};

const ESTIMATE = {
  type: 'olt_failure',
  target: { id: 'olt_1', name: 'Gulshan OLT', vendor: 'huawei' },
  mapped: true,
  readOnly: true,
  executesCommands: false,
  impact: { onus: 1, subscribers: 1, activeSubscribers: 1, inactiveSubscribers: 0, unmappedOnus: 0 },
  timing: { estimatedRepairMinutes: 180, estimatedRestorationAt: '2026-12-29T09:00:00.000Z' },
  technicians: { requestedCrew: 2, crewApplied: 1, staffed: true, total: 3, available: 1 },
  batches: [{ index: 1 }, { index: 2 }],
  revenue: { estimatedRevenueExposure: 750, currency: 'PKR' },
  assumptions: ['diagnosis takes 30 minute(s) before repair work starts'],
  confidence: { level: 'low', score: 0.35, reasons: ['only 50% of ONUs are mapped to subscribers'] },
  limitations: ['Estimate only — no live OLT/optical telemetry.'],
  provenance: STATE.provenance,
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  authState.role = 'admin';
  get.mockResolvedValue(STATE);
  post.mockImplementation((path) => {
    if (path === '/twin/simulate') return Promise.resolve(SIMULATION);
    if (path === '/twin/recovery/estimate') return Promise.resolve(ESTIMATE);
    return Promise.resolve({});
  });
});

describe('Digital Twin console', () => {
  it('labels the whole page as simulated and never pretends to poll devices', async () => {
    render(<MemoryRouter><DigitalTwin /></MemoryRouter>);
    expect(await screen.findByText(/simulated digital twin — no live device telemetry/i)).toBeTruthy();
    expect(screen.getByText(/no command is sent to any router, OLT or ONU/i)).toBeTruthy();
    expect(screen.getByText('device reachability, optical signal levels and live OLT/ONU state (never polled)')).toBeTruthy();
    expect(screen.getByText('Commands executed: none · data mode: simulated')).toBeTruthy();
    // Recorded facts are shown as records, not as measurements.
    expect(screen.getAllByText('Gulshan OLT').length).toBeGreaterThan(0);
    expect(screen.getByText('not polled')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/twin/state');
  });

  it('simulates an OLT failure from recorded ONU links and shows assumptions', async () => {
    render(<MemoryRouter><DigitalTwin /></MemoryRouter>);
    await screen.findAllByText('Gulshan OLT');
    fireEvent.click(screen.getByRole('button', { name: /simulate failure/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/twin/simulate', { type: 'olt_failure', id: 'olt_1' }));
    expect(await screen.findByText(/1 ONU\(s\) affected/i)).toBeTruthy();
    expect(screen.getByText(/monthly recurring revenue at risk/i)).toBeTruthy();
    expect(screen.getByText('every ONU recorded against this OLT loses service at once')).toBeTruthy();
    expect(screen.getByText('No live optical telemetry is available.')).toBeTruthy();
  });

  it('lets a technician estimate recovery but blocks simulations', async () => {
    authState.role = 'technician';
    render(<MemoryRouter><DigitalTwin /></MemoryRouter>);
    await screen.findAllByText('Gulshan OLT');
    expect(screen.getByRole('button', { name: /simulate failure/i }).disabled).toBe(true);
    expect(screen.getByText(/but not run failure simulations/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /estimate recovery/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/twin/recovery/estimate', { type: 'olt_failure', id: 'olt_1' }));
    expect(await screen.findByText(/confidence low/i)).toBeTruthy();
    expect(screen.getByText(/only 50% of ONUs are mapped to subscribers/)).toBeTruthy();
    expect(post).not.toHaveBeenCalledWith('/twin/simulate', expect.anything());
  });

  it('surfaces API failures instead of showing a stale or invented impact', async () => {
    post.mockRejectedValueOnce(new Error('OLT not found.'));
    render(<MemoryRouter><DigitalTwin /></MemoryRouter>);
    await screen.findAllByText('Gulshan OLT');
    fireEvent.click(screen.getByRole('button', { name: /simulate failure/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('OLT not found.');
    expect(screen.queryByText(/monthly recurring revenue at risk/i)).toBeNull();
  });
});
