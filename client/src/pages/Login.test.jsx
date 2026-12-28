import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const login = vi.fn();
const navigate = vi.fn();

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ login, user: null, loading: false }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

import Login from './Login';

const renderLogin = () => render(<MemoryRouter><Login /></MemoryRouter>);

describe('Login page', () => {
  beforeEach(() => { login.mockReset(); navigate.mockReset(); });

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

  it('surfaces authentication errors', async () => {
    login.mockRejectedValue(new Error('Invalid email or password.'));
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });
});
