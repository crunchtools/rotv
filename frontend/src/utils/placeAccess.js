/**
 * Who may create and edit places (points, destinations, linear features and the
 * organizations that group them): a full admin or a poi_admin. backend/middleware/auth.js
 * enforces the same rule. Deleting and merging places, running data-collection
 * jobs, and every user and settings control stay admin only.
 * @param {{isAdmin?: boolean, role?: string}|null|undefined} user As /auth/user returns it
 * @returns {boolean}
 */
export function canEditPlaces(user) {
  return Boolean(user && (user.isAdmin || user.role === 'admin' || user.role === 'poi_admin'));
}
