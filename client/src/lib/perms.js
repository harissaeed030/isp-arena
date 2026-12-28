export function hasPerm(user, permission) {
  if (!user) return false;
  if (permission === undefined || permission === null) return true;
  const perms = user.permissions || [];
  if (perms.includes('*') || perms.includes(permission)) return true;
  const [group] = String(permission).split('.');
  return perms.includes(`${group}.*`);
}

export function hasAny(user, permissions = []) {
  return permissions.some((p) => hasPerm(user, p));
}
