import { describe, it, expect } from 'vitest';
import { hasPerm, hasAny } from './perms';

describe('permission helpers', () => {
  const admin = { role: 'admin', permissions: ['customers.view', 'billing.view', 'ipam.manage'] };
  const support = { role: 'support', permissions: ['customers.view', 'tickets.update'] };
  const superAdmin = { role: 'super_admin', permissions: ['*'] };

  it('grants an exact permission', () => {
    expect(hasPerm(admin, 'customers.view')).toBe(true);
    expect(hasPerm(support, 'customers.view')).toBe(true);
  });

  it('denies permissions the role does not hold', () => {
    expect(hasPerm(support, 'billing.delete')).toBe(false);
    expect(hasPerm(admin, 'tenants.manage')).toBe(false);
  });

  it('treats * as full access', () => {
    expect(hasPerm(superAdmin, 'tenants.manage')).toBe(true);
    expect(hasPerm(superAdmin, 'anything.at.all')).toBe(true);
  });

  it('supports group wildcards', () => {
    expect(hasPerm({ permissions: ['billing.*'] }, 'billing.update')).toBe(true);
    expect(hasPerm({ permissions: ['billing.*'] }, 'customers.view')).toBe(false);
  });

  it('passes through when no permission is required', () => {
    expect(hasPerm(support, undefined)).toBe(true);
  });

  it('fails closed without a user', () => {
    expect(hasPerm(null, 'customers.view')).toBe(false);
  });

  it('hasAny matches any of the listed permissions', () => {
    expect(hasAny(support, ['billing.view', 'customers.view'])).toBe(true);
    expect(hasAny(support, ['billing.view', 'reports.view'])).toBe(false);
    expect(hasAny(support, [])).toBe(false);
  });
});
