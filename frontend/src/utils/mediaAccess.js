/**
 * Who sees the controls to add, edit, remove and moderate photos and videos on
 * any place. backend/middleware/auth.js enforces the same rule.
 * @param {{isAdmin?: boolean, role?: string}|null|undefined} user As /auth/user returns it
 * @returns {boolean}
 */
export function canManageMedia(user) {
  return Boolean(user && (user.isAdmin || user.role === 'admin' || user.role === 'media_admin'));
}
