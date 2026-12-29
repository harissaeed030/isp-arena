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
}));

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

beforeEach(() => {
  get.mockReset(); post.mockReset();
  get.mockResolvedValue(PAYLOAD);
  post.mockResolvedValue({ answer: 'Billed 100000, collected 80000.', readOnly: true, topic: 'revenue', disclaimer: 'read-only' });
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
});
