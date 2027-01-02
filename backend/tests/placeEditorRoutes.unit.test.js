/**
 * The poi_admin role on /api/admin: it reaches exactly the place create/edit
 * routes the frontend edit mode calls, and nothing else. The sweep walks the
 * real router, so a route added later is refused to place editors unless listed
 * here. Deleting and merging places, managing users and roles, changing settings
 * and running jobs stay admin only.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAdminRouter } from '../routes/admin.js';

const pool = { query: vi.fn() };
const router = createAdminRouter(pool, () => {});

function appAs(user) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.isAuthenticated = () => Boolean(user);
    req.user = user;
    next();
  });
  app.use('/api/admin', router);
  return app;
}

const poiAdmin = appAs({ id: 8, email: 'places@example.org', is_admin: false, role: 'poi_admin' });
const admin = appAs({ id: 1, email: 'admin@example.org', is_admin: true, role: 'admin' });
const mediaAdmin = appAs({ id: 5, email: 'photos@example.org', is_admin: false, role: 'media_admin' });
const viewer = appAs({ id: 6, email: 'hiker@example.org', is_admin: false, role: 'viewer' });

const PLACE_ROUTES = [
  'PUT /destinations/:id/coordinates',
  'PUT /destinations/:id',
  'POST /destinations',
  'POST /pois',
  'PUT /linear-features/:id',
  'DELETE /poi-associations/:id',
  'POST /poi-associations/batch'
];
// Open to everyone before this role existed.
const OPEN_ROUTES = ['GET /activities', 'GET /eras', 'GET /surfaces', 'GET /icons'];

const ROUTES = router.stack.filter(layer => layer.route).flatMap(({ route }) =>
  Object.keys(route.methods).map(method => ({ name: `${method.toUpperCase()} ${route.path}`, method, path: route.path })));

const send = (app, { method, path }) =>
  request(app)[method](`/api/admin${path.replace(/:\w+/g, '1')}`)
    .send(method === 'get' ? undefined : {
      name: 'Test Place', latitude: 41.2, longitude: -81.5,
      virtual_poi_id: 1, physical_poi_ids: [1], association_type: 'manages'
    });

// The test environment may let every request in as admin; these tests are about who gets in.
const bypass = process.env.BYPASS_AUTH;
beforeAll(() => { delete process.env.BYPASS_AUTH; });
afterAll(() => { if (bypass !== undefined) process.env.BYPASS_AUTH = bypass; });
beforeEach(() => {
  pool.query.mockReset();
  pool.query.mockImplementation(async (sql) => ({ rows: /COUNT\(\*\)/.test(sql) ? [{ count: '0' }] : [], rowCount: 0 }));
});

describe('place editors (poi_admin) on the admin API', () => {
  it('reach exactly the place create/edit routes, and nothing else', async () => {
    const reached = [];
    for (const route of ROUTES.filter(({ name }) => !OPEN_ROUTES.includes(name))) {
      const { status } = await send(poiAdmin, route);
      if (status !== 403) reached.push(route.name);
    }
    expect(reached.sort()).toEqual([...PLACE_ROUTES].sort());
  });

  it.each([['a viewer', viewer], ['a media admin', mediaAdmin]])(
    'keeps %s out of every place route', async (_who, app) => {
      for (const route of ROUTES.filter(({ name }) => PLACE_ROUTES.includes(name))) {
        expect((await send(app, route)).status, route.name).toBe(403);
      }
    });

  it('is still refused on delete, merge, users, settings and job routes', async () => {
    const forbidden = [
      'DELETE /destinations/:id',
      'DELETE /linear-features/:id',
      'GET /users',
      'PUT /users/:id/role',
      'GET /settings',
      'PUT /settings/:key',
      'POST /news/collect'
    ];
    for (const name of forbidden) {
      const route = ROUTES.find(r => r.name === name);
      expect(route, name).toBeTruthy();
      expect((await send(poiAdmin, route)).status, name).toBe(403);
    }
  });
});
