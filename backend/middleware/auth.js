function testBypass(req, role = 'admin') {
  if (process.env.NODE_ENV === 'test' && process.env.BYPASS_AUTH === 'true') {
    req.user = {
      id: 999,
      email: 'test-admin@rotv.local',
      is_admin: role === 'admin',
      role: role
    };
    return true;
  }
  return false;
}

function requireUser(allows, status, error) {
  return (req, res, next) => {
    if (testBypass(req, 'admin') || (req.isAuthenticated() && allows(req.user))) {
      return next();
    }
    res.status(status).json({ error });
  };
}

export const isAuthenticated = requireUser(() => true, 401, 'Authentication required');

export const isAdmin = requireUser(user => user.is_admin, 403, 'Admin access required');

/**
 * Who may add, edit, remove and moderate photos and videos on any place.
 * @param {{is_admin?: boolean, role?: string}|null|undefined} user
 * @returns {boolean}
 */
export function canManageMedia(user) {
  return Boolean(user && (user.is_admin || user.role === 'admin' || user.role === 'media_admin'));
}

export const isMediaAdmin = requireUser(canManageMedia, 403, 'Media admin access required');

/**
 * Who may create and edit places (points, destinations, linear features and the
 * organizations that group them): a full admin or a poi_admin. Deleting and
 * merging places, managing users and roles, changing settings and running jobs
 * stay admin only.
 * @param {{is_admin?: boolean, role?: string}|null|undefined} user
 * @returns {boolean}
 */
export function canEditPlaces(user) {
  return Boolean(user && (user.is_admin || user.role === 'admin' || user.role === 'poi_admin'));
}

export const isPoiAdmin = requireUser(canEditPlaces, 403, 'Place editor access required');

/**
 * Guard for moderation routes shared by news, events and media: a full admin may
 * act on any content type, a media admin only on 'photo' (every row of poi_media).
 * @param {(req: import('express').Request) => unknown[]} typesIn The content types a request acts on
 * @returns {import('express').RequestHandler}
 */
export function canModerate(typesIn) {
  return (req, res, next) => isMediaAdmin(req, res, () => {
    if (req.user.is_admin || typesIn(req).every(type => type === 'photo')) {
      return next();
    }
    res.status(403).json({ error: 'Media admins can only moderate photos and videos' });
  });
}

export function optionalAuth(req, res, next) {
  testBypass(req);
  next();
}
