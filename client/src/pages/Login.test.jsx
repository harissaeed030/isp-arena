import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const login = vi.fn();
const verifyMfa = vi.fn();
const navigate = vi.fn();

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ login, verifyMfa, user: null, loading: false }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

import Login from './Login';

const renderLogin = () => render(<MemoryRouter><Login /></MemoryRouter>);

describe('Login page', () => {
  beforeEach(() => { login.mockReset(); verifyMfa.mockReset(); navigate.mockReset(); });

  it('shows every demo role shortcut', () => {
    renderLogin();
    ['Admin', 'Manager', 'Support', 'Technician', 'Customer'].forEach((role) => {
      expect(screen.getByRole('button', { name: role })).toBeInTheDocument();
    });
  });

  it('fills credentials when a demo chip is clicked', () => {
    const { container } = renderLogin();
    fireEvent.click(screen.getByRole('button', { name: 'Support' }));
    expect(container.querySelector('input[type="email"]')).toHaveValue('support@isparena.com');
    expect(container.querySelector('input[type="password"]')).toHaveValue('support123');
  });

  it('signs in and routes staff to the dashboard', async () => {
    login.mockResolvedValue({ role: 'admin' });
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(login).toHaveBeenCalledWith('admin@isparena.com', 'admin123'));
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('routes customers to the portal', async () => {
    login.mockResolvedValue({ role: 'customer' });
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/portal'));
  });

  it('asks for the second factor before signing in', async () => {
    login.mockResolvedValue({ mfaRequired: true, mfaToken: 'challenge-1' });
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByLabelText('Authentication code')).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();

    verifyMfa.mockResolvedValue({ role: 'admin' });
    fireEvent.change(screen.getByLabelText('Authentication code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /^verify$/i }));
    await waitFor(() => expect(verifyMfa).toHaveBeenCalledWith('challenge-1', '123456'));
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('surfaces authentication errors', async () => {
    login.mockRejectedValue(new Error('Invalid email or password.'));
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });
});
