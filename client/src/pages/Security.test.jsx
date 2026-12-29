import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: (...a) => post(...a), put: (...a) => put(...a), del: (...a) => del(...a) },
  fmtDateTime: (d) => `DT ${d}`,
}));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'usr_admin', role: 'admin', name: 'Admin', permissions: ['*'] } }),
}));

import Security from './Security';

const STATUS = {
  jwtSecretConfigured: true, productionMode: false, activeUsers: 4, usersWithWeakFlag: 0,
  auditEntries: 12, backups: 2, sqlite: true, loginRateLimit: '8 / 10 min', apiRateLimit: '600 / min',
};

beforeEach(() => {
  get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset();
  del.mockResolvedValue({ ok: true });
  put.mockResolvedValue({ requiredRoles: ['admin'], roles: ['admin'], enforced: true, byRole: {}, usersRequiredWithoutMfa: [] });
  get.mockImplementation((p) => {
    if (p === '/security/status') return Promise.resolve(STATUS);
    if (p === '/security/sessions') return Promise.resolve([
      { id: 'sess_current', user: 'Admin', device: 'Chrome on Linux', ip: '10.0.0.5', created_at: '2026-12-29T08:00:00.000Z', last_seen_at: '2026-12-29T09:00:00.000Z', current: true, active: true },
      { id: 'sess_other', user: 'Admin', device: 'Firefox on macOS', ip: '10.0.0.9', created_at: '2026-12-28T08:00:00.000Z', last_seen_at: '2026-12-28T09:00:00.000Z', current: false, active: true },
    ]);
    if (p === '/backups') return Promise.resolve([]);
    if (p === '/backups/integrity') return Promise.resolve({ ok: true });
    if (p === '/auth/me') return Promise.resolve({ user: { mfaEnabled: false } });
    if (p === '/security/mfa-policy') return Promise.resolve({ requiredRoles: [], roles: ['admin', 'manager', 'support', 'technician', 'customer'], enforced: false, byRole: {}, usersRequiredWithoutMfa: [] });
    if (p === '/security/users/mfa') return Promise.resolve({ total: 2, users: [
      { id: 'usr_admin', name: 'Admin', email: 'admin@isparena.com', role: 'admin', mfaEnabled: true, backupCodesRemaining: 8 },
      { id: 'usr_manager', name: 'Manager', email: 'manager@isparena.com', role: 'manager', mfaEnabled: true, backupCodesRemaining: 10 },
    ] });
    return Promise.resolve({});
  });
  post.mockImplementation((p) => {
    if (p === '/auth/mfa/setup') return Promise.resolve({ secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' });
    if (p === '/auth/mfa/enable') return Promise.resolve({ enabled: true, backupCodes: ['AAAA-BBBB', 'CCCC-DDDD'] });
    return Promise.resolve({});
  });
});

describe('Security page two-factor enrollment', () => {
  it('shows the MFA card and reveals a secret on setup', async () => {
    render(<MemoryRouter><Security /></MemoryRouter>);
    expect(await screen.findByText('Two-factor authentication')).toBeInTheDocument();
    expect(screen.getByText('not enabled')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /enable two-factor/i }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/mfa/setup', {});
  });

  it('lets an admin enforce MFA for a role', async () => {
    render(<MemoryRouter><Security /></MemoryRouter>);
    expect(await screen.findByText('MFA enforcement')).toBeInTheDocument();
    expect(screen.getByText('optional')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'admin' }));
    fireEvent.click(screen.getByRole('button', { name: /save policy/i }));
    expect(await screen.findByText(/MFA now required for: admin/)).toBeInTheDocument();
    expect(put).toHaveBeenCalledWith('/security/mfa-policy', { requiredRoles: ['admin'] });
  });

  it('lists enrolled staff and resets a colleague\'s factor', async () => {
    window.confirm = () => true;
    render(<MemoryRouter><Security /></MemoryRouter>);
    expect(await screen.findByText('MFA recovery')).toBeInTheDocument();
    expect(screen.getByText(/8 backup code/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^reset$/i })[0]);
    expect(post).toHaveBeenCalledWith('/security/users/usr_manager/mfa-reset', {});
    expect(await screen.findByText(/Two-factor reset for manager@isparena.com/)).toBeInTheDocument();
  });

  it('lists real sessions with device info and revokes another device', async () => {
    render(<MemoryRouter><Security /></MemoryRouter>);
    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();
    expect(screen.getByText('this device')).toBeInTheDocument();
    expect(screen.getByText('Firefox on macOS')).toBeInTheDocument();

    // Only the non-current session gets a sign-out control.
    const buttons = screen.getAllByRole('button', { name: /sign out/i });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(del).toHaveBeenCalledWith('/security/sessions/sess_other');
    expect(await screen.findByText('Session revoked.')).toBeInTheDocument();
  });

  it('confirms with a code and shows backup codes once', async () => {
    render(<MemoryRouter><Security /></MemoryRouter>);
    await screen.findByText('Two-factor authentication');
    fireEvent.click(screen.getByRole('button', { name: /enable two-factor/i }));
    await screen.findByText('JBSWY3DPEHPK3PXP');
    fireEvent.change(screen.getByLabelText('Confirmation code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }));
    expect(await screen.findByText('AAAA-BBBB')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/mfa/enable', { code: '123456' });
    expect(screen.getByText(/Store the backup codes offline/)).toBeInTheDocument();
  });
});
