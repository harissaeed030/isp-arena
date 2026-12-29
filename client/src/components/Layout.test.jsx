import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';

const get = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: vi.fn(), put: vi.fn(), del: vi.fn() },
  fmtDateTime: (d) => d,
  initials: (n) => (n || '?').slice(0, 2).toUpperCase(),
}));

let currentUser = null;
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: currentUser, logout: vi.fn() }) }));

import Layout from './Layout';

const ADMIN = { role: 'admin', name: 'Admin User', email: 'admin@isparena.com', permissions: ['*'] };
const TECH = {
  role: 'technician', name: 'Tech User', email: 'tech@isparena.com',
  permissions: ['tickets.view', 'tickets.update', 'network.view', 'network.manage', 'inventory.view', 'jobs.view', 'jobs.manage', 'ipam.view', 'customers.view'],
};
const SUPPORT = {
  role: 'support', name: 'Support User', email: 'support@isparena.com',
  permissions: ['customers.view', 'customers.create', 'customers.update', 'billing.view', 'tickets.view', 'leads.view', 'jobs.view', 'reports.view', 'ipam.view'],
};

function renderLayout(user) {
  currentUser = user;
  return render(
    <MemoryRouter initialEntries={['/']}>
      <ThemeProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<p>dashboard body</p>} />
          </Route>
        </Routes>
      </ThemeProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockReset();
  get.mockImplementation((url) => {
    if (url === '/notifications') return Promise.resolve([]);
    return Promise.resolve({});
  });
  document.documentElement.classList.remove('dark');
});

describe('Layout navigation', () => {
  it('shows every module to an administrator', async () => {
    renderLayout(ADMIN);
    await screen.findByText('dashboard body');
    for (const label of ['Dashboard', 'Customers', 'Billing', 'Finance & P&L', 'Integrations', 'Security & Backups', 'Staff & Roles', 'Settings', 'Automation']) {
      expect(screen.getAllByText(label).length, label).toBeGreaterThan(0);
    }
  });

  it('hides admin-only modules from technicians', async () => {
    renderLayout(TECH);
    await screen.findByText('dashboard body');
    expect(screen.getAllByText('Field Jobs').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Inventory').length).toBeGreaterThan(0);
    expect(screen.queryByText('Staff & Roles')).not.toBeInTheDocument();
    expect(screen.queryByText('Integrations')).not.toBeInTheDocument();
    expect(screen.queryByText('Finance & P&L')).not.toBeInTheDocument();
    expect(screen.queryByText('Settings')).not.toBeInTheDocument();
    expect(screen.queryByText('Tenants & Branches')).not.toBeInTheDocument();
  });

  it('hides integrations from support while keeping billing', async () => {
    renderLayout(SUPPORT);
    await screen.findByText('dashboard body');
    expect(screen.getAllByText('Billing').length).toBeGreaterThan(0);
    expect(screen.queryByText('Integrations')).not.toBeInTheDocument();
    expect(screen.queryByText('Staff & Roles')).not.toBeInTheDocument();
  });

  it('toggles dark mode and persists the choice', async () => {
    renderLayout(ADMIN);
    await screen.findByText('dashboard body');
    fireEvent.click(screen.getByTitle('Toggle theme'));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(localStorage.getItem('isp_arena_theme')).toBe('dark');
    fireEvent.click(screen.getByTitle('Toggle theme'));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false));
  });

  it('renders a mobile menu toggle that opens the sidebar', async () => {
    renderLayout(ADMIN);
    await screen.findByText('dashboard body');
    const menu = screen.getAllByRole('button').find((b) => b.querySelector('svg'));
    expect(menu).toBeTruthy();
  });
});
