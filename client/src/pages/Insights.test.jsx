import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
const post = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: (...a) => post(...a) },
  money: (n) => `Rs ${n}`,
  num: (n) => String(n),
  fmtDateTime: (d) => `DT ${d}`,
}));

const authState = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { role: authState.role, name: 'Test Admin' } }) }));

import Insights from './Insights';

const PAYLOAD = {
  generatedAt: '2026-12-29T00:00:00.000Z', readOnly: true,
  revenue: { month: '2026-12', billed: 100000, collected: 80000, outstanding: 20000, collectionRate: 80, trend: [] },
  customers: { active: 42, suspended: 3, churned: 1, newThisMonth: 5 },
  churnRisks: [{ customerId: 'cus_1', name: 'Risky Subscriber', score: 75, reasons: ['2 invoices overdue >15 days'] }],
  billingAnomalies: [{ type: 'duplicate_payment', invoiceId: 'inv_1', amount: 500 }],
  tickets: { open: 4, breached: 1, byPriority: { high: 2 }, byCategory: {} },
  network: { nodes: 5, down: 1, suspendedCustomers: 3 },
  inventory: { belowReorder: [{ id: 'itm_1', name: 'Router X', inStock: 1, reorderLevel: 5 }] },
};

const QUEUE = {
  total: 1, counts: { pending: 1 },
  governance: { requireDualControl: true, executionAllowlist: ['open_review_ticket'], nonExecutable: ['review_billing_anomalies'] },
  proposals: [{
    id: 'aip_1', runId: 'air_1', agentId: 'revenue-guardian', actionType: 'open_review_ticket',
    title: 'Open an internal review ticket', summary: '2 billing anomaly(ies) need human review.',
    executable: true, executionNote: 'Creates an internal ticket only.', status: 'pending',
    proposedBy: { name: 'Sara Malik', role: 'manager' }, createdAt: '2026-12-28T00:00:00.000Z', expiresAt: '2027-01-04T00:00:00.000Z',
    decision: null, execution: null,
  }],
};

beforeEach(() => {
  get.mockReset(); post.mockReset();
  authState.role = 'admin';
  get.mockImplementation((p) => {
    if (p.startsWith('/ai/proposals')) return Promise.resolve(QUEUE);
    if (p.startsWith('/workflows/rules')) {
      return Promise.resolve({ total: 1, rules: [{ id: 'wfr_1', name: 'Burst of writes', eventType: 'api.write', count: 2, windowMinutes: 10, proposalAction: 'open_review_ticket', enabled: true }] });
    }
    if (p === '/workflows/scheduler') {
      return Promise.resolve({
        enabled: true, intervalSeconds: 60, status: 'ok',
        nextRunAt: '2026-12-29T00:01:00.000Z', lastRunAt: '2026-12-29T00:00:00.000Z',
        consecutiveFailures: 0, lastError: null,
      });
    }
    if (p === '/workflows/runs') {
      return Promise.resolve({ runs: [{ id: 'wfn_1', at: '2026-12-29T00:00:00.000Z', status: 'completed', rulesEvaluated: 2, proposalsCreated: 1 }] });
    }
    if (p.startsWith('/events')) {
      return Promise.resolve({ total: 1, counts: { api: 1 }, retention: { enabled: true, retentionDays: 30, maxRows: 5000 }, events: [
        { id: 'evt_1', at: '2026-12-28T10:00:00.000Z', type: 'api.write', action: 'Created customer', method: 'POST', path: '/customers', actorName: 'System Administrator' },
      ] });
    }
    return Promise.resolve(PAYLOAD);
  });
  post.mockImplementation((p) => {
    if (p.startsWith('/ai/proposals/')) return Promise.resolve({ executed: true, proposal: { ...QUEUE.proposals[0], status: 'executed' } });
    if (p === '/workflows/run') return Promise.resolve({ dryRun: true, rulesEvaluated: 2, outcomes: [{ matched: true }, { matched: false }], proposalsCreated: [] });
    if (p === '/workflows/scheduler/run') return Promise.resolve({ ok: true, rulesEvaluated: 2, proposalsCreated: ['aip_new'] });
    return Promise.resolve({ answer: 'Billed 100000, collected 80000.', readOnly: true, topic: 'revenue', disclaimer: 'read-only' });
  });
});

describe('AI Insights page', () => {
  it('renders tenant metrics and risk lists', async () => {
    render(<MemoryRouter><Insights /></MemoryRouter>);
    expect(await screen.findByText('Billed this month')).toBeInTheDocument();
    expect(screen.getByText('Rs 100000')).toBeInTheDocument();
    expect(screen.getByText('Risky Subscriber')).toBeInTheDocument();
    expect(screen.getByText(/duplicate_payment/)).toBeInTheDocument();
    expect(screen.getByText('Router X')).toBeInTheDocument();
    expect(screen.getByText(/5 node\(s\) monitored/)).toBeInTheDocument();
  });

  it('asks a question and shows the read-only answer', async () => {
    render(<MemoryRouter><Insights /></MemoryRouter>);
    await screen.findByText('Billed this month');
    fireEvent.change(screen.getByLabelText('Ask the assistant'), { target: { value: 'How is revenue?' } });
    fireEvent.click(screen.getByRole('button', { name: /^ask$/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/assistant/ask', { question: 'How is revenue?' }));
    expect(await screen.findByText('Billed 100000, collected 80000.')).toBeInTheDocument();
    expect(screen.getByText('read-only')).toBeInTheDocument();
  });

  it('shows pending proposals and approves one', async () => {
    render(<MemoryRouter><Insights /></MemoryRouter>);
    expect(await screen.findByText('Open an internal review ticket')).toBeInTheDocument();
    expect(screen.getByText(/2 billing anomaly/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^approve$/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ai/proposals/aip_1/approve', {}));
    expect(await screen.findByText(/approved and executed/i)).toBeInTheDocument();
  });

  it('shows the append-only platform activity log', async () => {
    render(<MemoryRouter><Insights /></MemoryRouter>);
    expect(await screen.findByText('Created customer')).toBeInTheDocument();
    expect(screen.getByText(/System Administrator · POST \/customers/)).toBeInTheDocument();
  });

  it('lists workflow rules and dry-runs them without creating anything', async () => {
    render(<MemoryRouter><Insights /></MemoryRouter>);
    expect(await screen.findByText('Burst of writes')).toBeInTheDocument();
    expect(screen.getByText(/2× api\.write within 10m/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /dry run/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/workflows/run', { dryRun: true }));
    expect(await screen.findByText(/1 of 2 rule\(s\) matched in a dry run/)).toBeInTheDocument();
  });

  it('shows scheduler status and runs a manual evaluation without executing actions', async () => {
    render(<MemoryRouter><Insights /></MemoryRouter>);
    expect(await screen.findByText('Scheduled evaluator')).toBeInTheDocument();
    expect(screen.getByText(/Every 60s/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /run scheduler now/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/workflows/scheduler/run', {}));
    expect(await screen.findByText(/Scheduled evaluation complete/)).toBeInTheDocument();
  });

  it('does not offer approval controls to managers', async () => {
    authState.role = 'manager';
    render(<MemoryRouter><Insights /></MemoryRouter>);
    expect(await screen.findByText('Open an internal review ticket')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument();
    expect(screen.getByText('admin approval')).toBeInTheDocument();
  });
});
