import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Badge, StatCard, Pagination, Modal, Progress, EmptyState } from './ui';

describe('UI kit', () => {
  it('renders status badges with the mapped tone', () => {
    render(<Badge tone="active">active</Badge>);
    const badge = screen.getByText('active');
    expect(badge).toBeInTheDocument();
    expect(badge.className).toMatch(/emerald/);
  });

  it('falls back to a neutral tone for unknown statuses', () => {
    render(<Badge tone="something-unknown">weird</Badge>);
    expect(screen.getByText('weird').className).toMatch(/slate/);
  });

  it('renders a stat card with label, value and subtitle', () => {
    render(<StatCard label="Active subscribers" value="36" sub="48 total" />);
    expect(screen.getByText('Active subscribers')).toBeInTheDocument();
    expect(screen.getByText('36')).toBeInTheDocument();
    expect(screen.getByText('48 total')).toBeInTheDocument();
  });

  it('hides pagination for a single page and calls onChange otherwise', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Pagination page={1} pages={1} total={3} onChange={onChange} />);
    expect(screen.queryByText(/Next/)).not.toBeInTheDocument();

    rerender(<Pagination page={1} pages={3} total={30} onChange={onChange} />);
    fireEvent.click(screen.getByText(/Next/));
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it('closes a modal on Escape', () => {
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title="Edit customer"><p>body</p></Modal>);
    expect(screen.getByText('Edit customer')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders nothing for a closed modal', () => {
    render(<Modal open={false} onClose={() => {}} title="Hidden"><p>body</p></Modal>);
    expect(screen.queryByText('Hidden')).not.toBeInTheDocument();
  });

  it('clamps progress between 0 and 100', () => {
    const { container } = render(<Progress value={140} />);
    const bar = container.firstChild.firstChild;
    expect(bar.style.width).toBe('100%');
    const clamped = render(<Progress value={-20} />);
    expect(clamped.container.firstChild.firstChild.style.width).toBe('0%');
  });

  it('renders an empty state with an action', () => {
    render(<EmptyState title="No customers" subtitle="Add one" action={<button>New</button>} />);
    expect(screen.getByText('No customers')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New' })).toBeInTheDocument();
  });
});
