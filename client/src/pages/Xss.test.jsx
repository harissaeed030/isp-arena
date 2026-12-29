import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: vi.fn(), put: vi.fn(), del: vi.fn() },
  money: (n) => `Rs ${n}`,
  fmtDate: () => '01 Jan 2026',
  initials: (n = '') => n.slice(0, 2).toUpperCase(),
}));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'admin', permissions: ['*'] } }),
}));

import Customers from './Customers';

const XSS_NAME = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';

beforeEach(() => {
  window.__xss = undefined;
  get.mockReset();
  get.mockImplementation((url) => {
    if (url.startsWith('/customers')) {
      return Promise.resolve({
        items: [{
          id: 'cus_xss', name: XSS_NAME, email: 'x@example.test', phone: '0300', city: 'Karachi',
          area: 'Area', status: 'active', planId: 'pln_1', createdAt: '2026-01-01',
        }],
        total: 1, page: 1, limit: 12, pages: 1,
      });
    }
    if (url === '/plans') return Promise.resolve([]);
    return Promise.resolve({});
  });
});

describe('XSS rendering', () => {
  it('renders stored HTML payloads as text, creating no script or img nodes', async () => {
    const { container } = render(
      <MemoryRouter>
        <Customers />
      </MemoryRouter>,
    );
    expect(await screen.findByText(XSS_NAME)).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();
  });
});
