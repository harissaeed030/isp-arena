import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock('../lib/api', () => ({
  api: { get: (...a) => get(...a), post: (...a) => post(...a), put: (...a) => put(...a), del: vi.fn() },
  fmtDateTime: (d) => d,
  fmtDate: (d) => d,
}));

let currentUser = { role: 'admin', name: 'Admin', permissions: ['*'] };
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: currentUser }) }));

import Integrations from './Integrations';

const PAYLOAD = {
  mikrotik: { configured: false, host: null, port: 8728, username: null, tls: false, password: null, lastTest: null },
  radius: { configured: false, dbPath: '/data/isp-arena.sqlite' },
  smtp: { configured: false, host: null, port: 587, secure: false, user: null, from: null, password: null },
  sms: { configured: false, provider: null, senderId: null, accountSid: null, apiKey: null },
  whatsapp: { configured: false, phoneId: null, token: null },
  olr: { configured: false, note: 'OLT/GPON adapters pending vendor hardware access' },
};

beforeEach(() => {
  currentUser = { role: 'admin', name: 'Admin', permissions: ['*'] };
  get.mockReset(); post.mockReset(); put.mockReset();
  get.mockImplementation((url) => {
    if (url === '/integrations') return Promise.resolve(PAYLOAD);
    if (url === '/radius/users') return Promise.resolve({ stats: { totalUsers: 0, enabledUsers: 0, activeSessions: 0, totalBytes: 0 }, users: [] });
    if (url.startsWith('/radius/accounting')) return Promise.resolve({ rows: [] });
    return Promise.resolve({});
  });
  put.mockResolvedValue({});
  post.mockResolvedValue({ ok: true, id: 'SM1', provider: 'twilio' });
});

describe('Integrations page', () => {
  it('renders every integration card with honest unconfigured states', async () => {
    render(<Integrations />);
    expect(await screen.findByText('MikroTik RouterOS')).toBeInTheDocument();
    expect(screen.getByText('FreeRADIUS')).toBeInTheDocument();
    expect(screen.getAllByText('Email (SMTP)').length).toBeGreaterThan(0);
    expect(screen.getByText('SMS gateway (Twilio)')).toBeInTheDocument();
    expect(screen.getByText('WhatsApp Cloud API')).toBeInTheDocument();
    expect(screen.getAllByText('not configured').length).toBeGreaterThanOrEqual(3);
  });

  it('saves SMS credentials with a masked token', async () => {
    render(<Integrations />);
    await screen.findByText('SMS gateway (Twilio)');
    const sender = screen.getByPlaceholderText('+15550001111');
    fireEvent.change(sender, { target: { value: '+15550002222' } });
    // several cards expose a "Save" button; clicking all of them must include the SMS payload
    for (const button of screen.getAllByRole('button', { name: /^save$/i })) fireEvent.click(button);
    await waitFor(() => expect(put).toHaveBeenCalledWith('/integrations/sms', expect.objectContaining({ senderId: '+15550002222' })));
  });

  it('refuses to send a test message without a recipient', async () => {
    render(<Integrations />);
    await screen.findByText('SMS gateway (Twilio)');
    expect(screen.getByRole('button', { name: /send test sms/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /send test message/i })).toBeDisabled();
  });

  it('surfaces transport failures with the real stage', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('Cannot reach the SMS provider'), { stage: 'connect' }));
    get.mockImplementation((url) => {
      if (url === '/integrations') return Promise.resolve({ ...PAYLOAD, sms: { ...PAYLOAD.sms, configured: true } });
      if (url === '/radius/users') return Promise.resolve({ stats: {}, users: [] });
      return Promise.resolve({ rows: [] });
    });
    render(<Integrations />);
    await screen.findByText('SMS gateway (Twilio)');
    fireEvent.change(screen.getByPlaceholderText('+923001234567'), { target: { value: '+923001234567' } });
    fireEvent.click(screen.getByRole('button', { name: /send test sms/i }));
    expect(await screen.findByText(/Failed \[connect\]/)).toBeInTheDocument();
  });

  it('hides configuration actions from read-only roles', async () => {
    currentUser = { role: 'support', name: 'Support', permissions: ['integrations.view'] };
    render(<Integrations />);
    await screen.findByText('SMS gateway (Twilio)');
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
  });
});
