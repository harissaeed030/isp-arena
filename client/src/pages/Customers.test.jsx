import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: vi.fn(), del: vi.fn(), put: vi.fn() },
  money: (n) => `Rs ${n}`,
  fmtDate: (d) => d,
  initials: (n) => (n || '').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { role: 'admin', name: 'Admin', permissions: ['*'] } }) }));

import Customers from './Customers';

const page = (items, total = items.length) => ({ items, total, page: 1, pages: 1, limit: 12 });

const CUSTOMERS = [
  { id: 'cus_0001', name: 'Ahmed Khan', email: 'ahmed@example.com', phone: '03001234567', city: 'Karachi', status: 'active', planId: 'pln_20', plan: { id: 'pln_20', name: 'Home 20 Mbps', price: 2199 }, joinDate: '2026-01-01', openTickets: 1 },
  { id: 'cus_0002', name: 'Fatima Ali', email: 'fatima@example.com', phone: '03007654321', city: 'Lahore', status: 'suspended', planId: 'pln_30', plan: { id: 'pln_30', name: 'Home 30 Mbps', price: 2999 }, joinDate: '2026-02-01', openTickets: 0 },
];

beforeEach(() => {
  get.mockReset();
  get.mockImplementation((url) => {
    if (url.startsWith('/customers')) return Promise.resolve(page(CUSTOMERS));
    if (url === '/plans') return Promise.resolve([{ id: 'pln_20', name: 'Home 20 Mbps', price: 2199 }]);
    return Promise.resolve([]);
  });
});

const renderPage = () => render(<MemoryRouter><Customers /></MemoryRouter>);

describe('Customers page', () => {
  it('renders subscriber rows from the API', async () => {
    renderPage();
    expect(await screen.findByText('Ahmed Khan')).toBeInTheDocument();
    expect(screen.getByText('Fatima Ali')).toBeInTheDocument();
    expect(screen.getByText('Home 20 Mbps')).toBeInTheDocument();
  });

  it('shows status badges', async () => {
    renderPage();
    expect(await screen.findByText('active')).toBeInTheDocument();
    expect(screen.getByText('suspended')).toBeInTheDocument();
  });

  it('queries the API again when the search term changes', async () => {
    renderPage();
    await screen.findByText('Ahmed Khan');
    const search = screen.getByPlaceholderText(/search by name/i);
    fireEvent.change(search, { target: { value: 'fatima' } });
    await waitFor(() => {
      const calls = get.mock.calls.map((c) => c[0]).filter((u) => u.startsWith('/customers') && u.includes('q=fatima'));
      expect(calls.length).toBeGreaterThan(0);
    });
  });

  it('opens the new-customer modal', async () => {
    renderPage();
    await screen.findByText('Ahmed Khan');
    fireEvent.click(screen.getByRole('button', { name: /new customer/i }));
    expect(await screen.findByText('Create customer')).toBeInTheDocument();
  });

  it('renders an empty state when there are no matches', async () => {
    get.mockImplementation((url) => {
      if (url.startsWith('/customers')) return Promise.resolve(page([]));
      return Promise.resolve([]);
    });
    renderPage();
    expect(await screen.findByText(/no customers found/i)).toBeInTheDocument();
  });
});
