import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: (...a) => post(...a), put: (...a) => put(...a), del: vi.fn() },
  money: (n) => `Rs ${n}`,
  fmtDateTime: (d) => d,
  fmtDate: (d) => d,
}));
const user = { role: 'admin', name: 'Admin', permissions: ['*'] };
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user }) }));

import Automation from './Automation';

const STATUS = {
  settings: { enabled: false, graceDays: 3, disableRadius: true, disableMikrotik: false, notifyCustomer: true },
  candidates: 2,
  outstanding: 5400,
  suspendedCustomers: 1,
  lastRun: null,
  smtpConfigured: false,
};

const HISTORY = [{
  id: 'sus_1', action: 'suspend', customerName: 'Ahmed Khan', customerId: 'cus_1',
  reason: 'overdue', outstanding: 2199, daysLate: 12, actor: 'admin@isparena.com', at: '2026-12-20T10:00:00.000Z',
}];

beforeEach(() => {
  get.mockReset(); post.mockReset(); put.mockReset();
  get.mockImplementation((url) => {
    if (url === '/automation/status') return Promise.resolve(STATUS);
    if (url.startsWith('/automation/history')) return Promise.resolve(HISTORY);
    return Promise.resolve({});
  });
  post.mockResolvedValue({
    dryRun: true, ranAt: '2026-12-28T10:00:00.000Z', actor: 'admin',
    suspended: [{ customerId: 'cus_1', name: 'Ahmed Khan', outstanding: 2199, daysLate: 12, dryRun: true }],
    reactivated: [], skipped: [{ customerId: 'cus_2', reason: 'already suspended' }], errors: [], graceDays: 3,
  });
  put.mockResolvedValue({ enabled: true, graceDays: 0, disableRadius: true, disableMikrotik: false, notifyCustomer: true });
});

describe('Automation page', () => {
  it('shows the policy, candidate count and history', async () => {
    render(<Automation />);
    expect(await screen.findByText('Past grace period')).toBeInTheDocument();
    expect(screen.getByText('Rs 5400 outstanding')).toBeInTheDocument();
    expect(screen.getByText('Ahmed Khan')).toBeInTheDocument();
    expect(screen.getByText('overdue · 12d late')).toBeInTheDocument();
  });

  it('runs a dry run and shows the affected customer without claiming suspension', async () => {
    render(<Automation />);
    await screen.findByText('Past grace period');
    fireEvent.click(screen.getByRole('button', { name: /dry run/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/automation/run', { dryRun: true }));
    expect(await screen.findByText(/Dry run complete/)).toBeInTheDocument();
    expect(screen.getByText(/1 suspended · 0 reconnected · 1 skipped/)).toBeInTheDocument();
    expect(screen.getByText(/already suspended/)).toBeInTheDocument();
  });

  it('saves updated automation settings', async () => {
    render(<Automation />);
    await screen.findByText('Past grace period');
    const grace = screen.getByDisplayValue('3');
    fireEvent.change(grace, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/automation/settings', expect.objectContaining({ graceDays: 0 })));
    expect(await screen.findByText('Automation settings saved.')).toBeInTheDocument();
  });

  it('surfaces API failures', async () => {
    get.mockRejectedValueOnce(new Error('Forbidden'));
    render(<Automation />);
    expect(await screen.findByText('Forbidden')).toBeInTheDocument();
  });
});
