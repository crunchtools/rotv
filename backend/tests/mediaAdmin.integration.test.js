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
const YOUTUBE = { media_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', caption: 'Quarry tour' };

const pool = new pg.Pool({
  host: process.env.PGHOST || 'localhost',
  port: process.env.PGPORT || 5432,
  database: process.env.PGDATABASE || 'rotv_test',
  user: process.env.PGUSER || 'rotv',
  password: process.env.PGPASSWORD
});
const userIds = [];
let poiId;
let newsId;

async function signIn(role) {
  const email = `${role}-${Date.now()}@example.org`;
  const { rows: [user] } = await pool.query(
    `INSERT INTO users (email, name, oauth_provider, oauth_provider_id, is_admin, role, email_verified_at)
     VALUES ($1::varchar, $2, 'email', $1::varchar, false, $2, NOW()) RETURNING id`,
    [email, role]
  );
  userIds.push(user.id);
  await pool.query('INSERT INTO user_passwords (user_id, hash) VALUES ($1, $2)', [user.id, await hashPassword(PASSWORD)]);
  const agent = request.agent(BASE_URL);
  await agent.post('/auth/password/login').send({ email, password: PASSWORD }).expect(200);
  return agent;
}

const mediaRow = async (id) => (await pool.query('SELECT * FROM poi_media WHERE id = $1', [id])).rows[0];

beforeAll(async () => {
  poiId = (await pool.query(`INSERT INTO pois (name, poi_roles) VALUES ('Media Admin Test Quarry', '{point}') RETURNING id`)).rows[0].id;
  newsId = (await pool.query(
    `INSERT INTO poi_news (poi_id, title, moderation_status) VALUES ($1, 'Media admin test news', 'pending') RETURNING id`, [poiId]
  )).rows[0].id;
});

afterAll(async () => {
  await pool.query('DELETE FROM pois WHERE id = $1', [poiId]);
  await pool.query('DELETE FROM users WHERE id = ANY($1)', [userIds]);
  await pool.end();
});

describe('a signed-in media admin', () => {
  it('manages someone else\'s upload from the queue to removal, and nothing but media', async () => {
    const viewer = await signIn('viewer');
    const mediaAdmin = await signIn('media_admin');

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
    await mediaAdmin.post('/api/admin/moderation/approve').send({ type: 'photo', id }).expect(200);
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
    await mediaAdmin.delete(`/api/admin/pois/${poiId}`).expect(403);
    await mediaAdmin.post('/api/admin/moderation/approve').send({ type: 'news', id: newsId }).expect(403);
    await mediaAdmin.get('/api/admin/users').expect(403);
    await mediaAdmin.get('/api/admin/lists').expect(403);
    await mediaAdmin.get('/api/newsletter/stats').expect(403);
    const { rows: [place] } = await pool.query(
      'SELECT p.name, n.moderation_status FROM pois p JOIN poi_news n ON n.poi_id = p.id WHERE p.id = $1', [poiId]);
    expect(place).toEqual({ name: 'Media Admin Test Quarry', moderation_status: 'pending' });
  });
});
