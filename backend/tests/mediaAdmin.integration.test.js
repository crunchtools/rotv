/**
 * A signed-in media admin against the running server: add, edit, approve, feature
 * and remove media on a place, and be refused everything else about that place.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { hashPassword } from '../services/passwords.js';

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8080';
const PASSWORD = 'correct horse battery staple';
// A YouTube address, because the server refuses any other; the video is made up.
const YOUTUBE = { media_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=made-up', caption: 'Quarry tour' };

const pool = new pg.Pool({
  host: process.env.PGHOST || 'localhost',
  port: process.env.PGPORT || 5432,
  database: process.env.PGDATABASE || 'rotv_test',
  user: process.env.PGUSER || 'rotv',
  password: process.env.PGPASSWORD
});
// Fixed ids, as in the other suites on this database: they insert with ids of their
// own, so the sequences can hand out one that is taken.
const poiId = 998501;
const otherPoiId = 998502;
const newsId = 998501;
const USER_IDS = { viewer: 998501, media_admin: 998502 };
let viewer;
let mediaAdmin;

async function signIn(role) {
  const email = `${role}-${Date.now()}@example.org`;
  await pool.query(
    `INSERT INTO users (id, email, name, oauth_provider, oauth_provider_id, is_admin, role, email_verified_at)
     VALUES ($1, $2::varchar, $3, 'email', $2::varchar, false, $3, NOW())`,
    [USER_IDS[role], email, role]
  );
  await pool.query('INSERT INTO user_passwords (user_id, hash) VALUES ($1, $2)', [USER_IDS[role], await hashPassword(PASSWORD)]);
  const agent = request.agent(BASE_URL);
  await agent.post('/auth/password/login').send({ email, password: PASSWORD }).expect(200);
  return agent;
}

const mediaRow = async (id) => (await pool.query('SELECT * FROM poi_media WHERE id = $1', [id])).rows[0];

async function removeFixtures() {
  await pool.query('DELETE FROM pois WHERE id = ANY($1)', [[poiId, otherPoiId]]);
  await pool.query('DELETE FROM users WHERE id = ANY($1)', [Object.values(USER_IDS)]);
}

beforeAll(async () => {
  await removeFixtures();
  await pool.query(
    `INSERT INTO pois (id, name, poi_roles) VALUES ($1, 'Media Admin Test Quarry', '{point}'), ($2, 'Media Admin Test Lock', '{point}')`,
    [poiId, otherPoiId]
  );
  await pool.query(
    `INSERT INTO poi_news (id, poi_id, title, moderation_status) VALUES ($1, $2, 'Media admin test news', 'pending')`,
    [newsId, poiId]
  );
  viewer = await signIn('viewer');
  mediaAdmin = await signIn('media_admin');
});

afterAll(async () => {
  await removeFixtures();
  await pool.end();
});

describe('a signed-in media admin', () => {
  it('manages someone else\'s upload from the queue to removal, and nothing but media', async () => {
    const { body: upload } = await viewer.post(`/api/pois/${poiId}/media`).send(YOUTUBE).expect(200);
    const id = upload.media_id;

    const { body: queue } = await mediaAdmin.get('/api/admin/moderation/queue?limit=100').expect(200);
    expect(queue.items.every(item => item.content_type === 'photo')).toBe(true);
    expect(queue.items.find(item => item.id === id)).toMatchObject({ poi_name: 'Media Admin Test Quarry', description: 'Quarry tour' });
    const { body: pending } = await mediaAdmin.get('/api/admin/moderation/queue/count').expect(200);
    expect(pending.count).toBe(queue.total);

    await viewer.patch(`/api/admin/poi-media/${id}`).send({ caption: 'Mine' }).expect(403);
    await viewer.post('/api/admin/moderation/approve').send({ type: 'photo', id }).expect(403);

    await mediaAdmin.patch(`/api/admin/poi-media/${id}`).send({ caption: 'Deep Lock Quarry tour' }).expect(200);
    const statusAfter = async (action, body) => {
      await mediaAdmin.post(`/api/admin/moderation/${action}`).send(body).expect(200);
      return (await mediaRow(id)).moderation_status;
    };
    expect(await statusAfter('reject', { type: 'photo', id })).toBe('rejected');
    expect(await statusAfter('requeue', { type: 'photo', id })).toBe('pending');
    expect(await statusAfter('bulk-reject', { items: [{ type: 'photo', id }] })).toBe('rejected');
    expect(await statusAfter('requeue', { type: 'photo', id })).toBe('pending');
    expect(await statusAfter('bulk-approve', { items: [{ type: 'photo', id }] })).toBe('published');
    expect(await statusAfter('requeue', { type: 'photo', id })).toBe('pending');
    expect(await statusAfter('save', { type: 'photo', id, edits: { caption: 'Lock 28 tour' } })).toBe('pending');
    expect((await mediaRow(id)).caption).toBe('Lock 28 tour');
    expect(await statusAfter('edit-publish', { type: 'photo', id, edits: { caption: 'Deep Lock Quarry tour' } })).toBe('published');
    expect(await statusAfter('requeue', { type: 'photo', id })).toBe('pending');
    expect(await statusAfter('approve', { type: 'photo', id })).toBe('published');
    await viewer.patch(`/api/pois/${poiId}/media/${id}/set-primary`).expect(403);
    await mediaAdmin.patch(`/api/pois/${poiId}/media/${id}/set-primary`).expect(200);
    expect(await mediaRow(id)).toMatchObject({ caption: 'Deep Lock Quarry tour', moderation_status: 'published', role: 'primary' });

    const { body: own } = await mediaAdmin.post(`/api/pois/${poiId}/media`).send(YOUTUBE).expect(200);
    await viewer.delete(`/api/pois/${poiId}/media/${own.media_id}`).expect(403);
    for (const mediaId of [id, own.media_id]) {
      await mediaAdmin.delete(`/api/pois/${poiId}/media/${mediaId}`).expect(200);
      expect(await mediaRow(mediaId)).toBeUndefined();
    }

    await mediaAdmin.put(`/api/admin/pois/${poiId}`).send({ name: 'Renamed' }).expect(403);
    await mediaAdmin.delete(`/api/admin/destinations/${poiId}`).expect(403);
    await mediaAdmin.post('/api/admin/moderation/approve').send({ type: 'news', id: newsId }).expect(403);
    await mediaAdmin.get('/api/admin/users').expect(403);
    await mediaAdmin.get('/api/admin/lists').expect(403);
    await mediaAdmin.get('/api/newsletter/stats').expect(403);
    const { rows: [place] } = await pool.query(
      'SELECT p.name, n.moderation_status FROM pois p JOIN poi_news n ON n.poi_id = p.id WHERE p.id = $1', [poiId]);
    expect(place).toEqual({ name: 'Media Admin Test Quarry', moderation_status: 'pending' });
  });

  // The server under test has no image server, so it can never delete a file.
  it.each([
    ['from the place', id => `/api/pois/${poiId}/media/${id}`],
    ['from the queue', id => `/api/admin/poi-media/${id}?permanent=true`]
  ])('is told when a photo\'s file cannot be deleted %s, and the photo stays', async (_where, url) => {
    const { rows: [{ id }] } = await pool.query(
      `INSERT INTO poi_media (poi_id, media_type, image_server_asset_id, role, moderation_status)
       VALUES ($1, 'image', 'a3124-no-such-file', 'gallery', 'pending') RETURNING id`, [poiId]);
    const { body } = await mediaAdmin.delete(url(id)).expect(502);
    expect(body).toEqual({ error: 'The image server could not delete the file' });
    expect(await mediaRow(id)).toMatchObject({ image_server_asset_id: 'a3124-no-such-file' });
    await pool.query('DELETE FROM poi_media WHERE id = $1', [id]);
  });

  it('shows a signed-out visitor every queue decision at once', async () => {
    const { body: { media_id: id } } = await viewer.post(`/api/pois/${poiId}/media`).send(YOUTUBE).expect(200);
    // Reading also fills the server's cache, so each step starts from a cached answer.
    const visitorSees = async (place = poiId) =>
      (await request(BASE_URL).get(`/api/pois/${place}/media`).expect(200)).body.all_media.map(m => [m.id, m.caption]);
    const decide = (action, body) => mediaAdmin.post(`/api/admin/moderation/${action}`).send(body).expect(200);
    const one = { type: 'photo', id };
    const bulk = { items: [one] };
    const shown = [[id, 'Quarry tour']];

    const steps = [
      ['approve', one, shown], ['reject', one, []],
      ['bulk-approve', bulk, shown], ['bulk-reject', bulk, []],
      ['edit-publish', { ...one, edits: { caption: 'Lock 28' } }, [[id, 'Lock 28']]],
      ['save', { ...one, edits: { caption: 'Quarry tour' } }, shown],
      ['requeue', one, []]
    ];
    expect(await visitorSees()).toEqual([]);
    for (const [action, body, expected] of steps) {
      await decide(action, body);
      expect.soft(await visitorSees(), action).toEqual(expected);
    }

    await decide('approve', one);
    await visitorSees();
    await visitorSees(otherPoiId);
    await decide('save', { ...one, edits: { poi_id: otherPoiId } });
    expect.soft(await visitorSees(), 'the place it left').toEqual([]);
    expect.soft(await visitorSees(otherPoiId), 'the place it went to').toEqual(shown);
  });
});
