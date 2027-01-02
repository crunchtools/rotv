/**
 * The media_admin role on /api/admin: it reaches every photo and video route and
 * the moderation queue for media, and nothing else. The sweep walks the real
 * router, so a route added later is refused to media admins unless listed here.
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

const mediaAdmin = appAs({ id: 5, email: 'photos@example.org', is_admin: false, role: 'media_admin' });
const admin = appAs({ id: 1, email: 'admin@example.org', is_admin: true, role: 'admin' });
const viewer = appAs({ id: 6, email: 'hiker@example.org', is_admin: false, role: 'viewer' });
const poiAdmin = appAs({ id: 8, email: 'places@example.org', is_admin: false, role: 'poi_admin' });

const MEDIA_ROUTES = [
  'POST /pois/:id/image',
  'POST /pois/:id/image-base64',
  'DELETE /pois/:id/image',
  'GET /poi-media',
  'PATCH /poi-media/:id',
  'DELETE /poi-media/:id',
  'GET /moderation/media',
  'POST /moderation/media/:id/approve',
  'POST /moderation/media/:id/reject',
  'GET /moderation/queue',
  'GET /moderation/queue/count',
  'GET /moderation/item/:type/:id',
  'POST /moderation/approve',
  'POST /moderation/reject',
  'POST /moderation/bulk-approve',
  'POST /moderation/bulk-reject',
  'POST /moderation/edit-publish',
  'POST /moderation/save',
  'POST /moderation/requeue'
];
// Open to everyone, or to anyone signed in, before this role existed.
const OPEN_ROUTES = ['GET /activities', 'GET /eras', 'GET /surfaces', 'GET /icons', 'POST /photos/submit'];

const ROUTES = router.stack.filter(layer => layer.route).flatMap(({ route }) =>
  Object.keys(route.methods).map(method => ({ name: `${method.toUpperCase()} ${route.path}`, method, path: route.path })));

const send = (app, { method, path }, type = 'photo') =>
  request(app)[method](`/api/admin${path.replace(':type', type).replace(/:\w+/g, '1')}`)
    .send(method === 'get' ? undefined : { type, id: 1, items: [{ type, id: 1 }], edits: { caption: 'Quarry' }, caption: 'Quarry' });

// The test environment may let every request in as admin; these tests are about who gets in.
const bypass = process.env.BYPASS_AUTH;
beforeAll(() => { delete process.env.BYPASS_AUTH; });
afterAll(() => { if (bypass !== undefined) process.env.BYPASS_AUTH = bypass; });
beforeEach(() => {
  pool.query.mockReset();
  pool.query.mockImplementation(async (sql) => ({ rows: /COUNT\(\*\)/.test(sql) ? [{ count: '0' }] : [], rowCount: 0 }));
});

describe('media admins on the admin API', () => {
  it('reach exactly the media routes', async () => {
    const reached = [];
    for (const route of ROUTES.filter(({ name }) => !OPEN_ROUTES.includes(name))) {
      pool.query.mockClear();
      const { status } = await send(mediaAdmin, route);
      if (status === 403) expect(pool.query, route.name).not.toHaveBeenCalled();
      else reached.push(route.name);
    }
    expect(reached.sort()).toEqual([...MEDIA_ROUTES].sort());
  });

  it.each([['a viewer', viewer], ['a POI admin', poiAdmin], ['a signed-out visitor', appAs(null)]])(
    'keeps %s out of every media route', async (_who, app) => {
      for (const route of ROUTES.filter(({ name }) => MEDIA_ROUTES.includes(name))) {
        expect((await send(app, route)).status, route.name).toBe(403);
      }
      expect(pool.query).not.toHaveBeenCalled();
    });

  it.each(['news', 'event', undefined])('cannot moderate type %s', async (type) => {
    const typed = ROUTES.filter(({ name }) => /^POST \/moderation\/(approve|reject|bulk-approve|bulk-reject|edit-publish|save|requeue)$/.test(name));
    expect(typed).toHaveLength(7);
    for (const route of typed) {
      expect((await send(mediaAdmin, route, type ?? null)).status, route.name).toBe(403);
    }
    if (type) await request(mediaAdmin).get(`/api/admin/moderation/item/${type}/1`).expect(403);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('cannot slip a news item into a bulk action', async () => {
    const items = [{ type: 'photo', id: 1 }, { type: 'news', id: 2 }];
    await request(mediaAdmin).post('/api/admin/moderation/bulk-approve').send({ items }).expect(403);
    await request(mediaAdmin).post('/api/admin/moderation/bulk-reject').send({ items }).expect(403);
    expect(pool.query).not.toHaveBeenCalled();
    await request(admin).post('/api/admin/moderation/bulk-approve').send({ items }).expect(200);
  });

  it('see only media in the queue, whatever they ask for', async () => {
    await request(mediaAdmin).get('/api/admin/moderation/queue?type=news').expect(200);
    for (const [, params] of pool.query.mock.calls) expect(params).toContain('photo');
    await request(mediaAdmin).get('/api/admin/moderation/queue/count').expect(200);
    expect(pool.query.mock.lastCall[1]).toEqual(['photo']);

    await request(admin).get('/api/admin/moderation/queue/count').expect(200);
    expect(pool.query.mock.lastCall[1]).toEqual([null]);
  });

  it('are not shown who uploaded something; full admins are', async () => {
    pool.query.mockResolvedValue({ rows: [{ id: 4, caption: 'Quarry', submitted_by_email: 'hiker@example.org' }] });
    for (const path of ['/api/admin/poi-media', '/api/admin/moderation/media']) {
      expect((await request(mediaAdmin).get(path)).body).toEqual([{ id: 4, caption: 'Quarry' }]);
      expect((await request(admin).get(path)).body[0].submitted_by_email).toBe('hiker@example.org');
    }
  });
});

describe('creating content from the queue', () => {
  const fields = { title: 'Porch', poi_id: 4, caption: 'Porch' };

  it.each(['photo', 'video', 'toString'])('refuses type %s, which would have no file, and writes nothing', async (type) => {
    const res = await request(admin).post('/api/admin/moderation/create').send({ type, fields });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/news or event/);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('still creates news', async () => {
    pool.query.mockResolvedValue({ rows: [{ id: 12 }] });
    const res = await request(admin).post('/api/admin/moderation/create').send({ type: 'news', fields });
    expect(res.body).toEqual({ success: true, id: 12 });
  });
});
