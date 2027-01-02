/**
 * The MCP tools queue_counts and stats_content count the photos the moderation page shows.
 * One repeatable-read transaction, rolled back: other suites change media at the same time.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { mcpMiddleware } from '../services/mcpServer.js';
import { getPendingCount, getQueue } from '../services/moderationService.js';

const TOKEN = 'photo-counts-test-token';
const ADMIN_ID = 998601;
const POI_ID = 998601;

const pool = new pg.Pool({
  host: process.env.PGHOST || 'localhost',
  port: process.env.PGPORT || 5432,
  database: process.env.PGDATABASE || 'rotv_test',
  user: process.env.PGUSER || 'rotv',
  password: process.env.PGPASSWORD
});
const app = express();
let client;
// The tools send queries side by side, as a pool allows; one connection takes them in turn.
let lastQuery = Promise.resolve();
const transaction = {
  query: (...args) => {
    lastQuery = lastQuery.then(() => client.query(...args));
    return lastQuery;
  }
};

async function callTool(name) {
  const rpc = (body, session = {}) => request(app).post('/mcp')
    .set({ Authorization: `Bearer ${TOKEN}`, Accept: 'application/json, text/event-stream', ...session })
    .send({ jsonrpc: '2.0', ...body });
  const opened = await rpc({
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }
  }).expect(200);
  const session = { 'Mcp-Session-Id': opened.headers['mcp-session-id'] };
  await rpc({ method: 'notifications/initialized' }, session).expect(202);
  const answer = await rpc({ id: 2, method: 'tools/call', params: { name, arguments: {} } }, session).expect(200);
  const message = answer.text.split('\n').find((line) => line.startsWith('data: ')).slice('data: '.length);
  return JSON.parse(JSON.parse(message).result.content[0].text);
}

const photosIn = (counts) => Object.fromEntries(
  counts.filter((row) => row.content_type === 'photo').map((row) => [row.moderation_status, Number(row.count)])
);

beforeAll(async () => {
  client = await pool.connect();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await client.query(
    `INSERT INTO users (id, email, name, oauth_provider, oauth_provider_id, is_admin, mcp_token)
     VALUES ($1, 'photo-counts@example.org', 'Photo Counts', 'email', 'photo-counts@example.org', TRUE, $2)`,
    [ADMIN_ID, TOKEN]
  );
  await client.query(`INSERT INTO pois (id, name, poi_roles) VALUES ($1, 'Photo Counts Test Quarry', '{point}')`, [POI_ID]);
  app.all('/mcp', mcpMiddleware(transaction, null));
});

afterAll(async () => {
  await client.query('ROLLBACK');
  client.release();
  await pool.end();
});

describe('photo counts in the MCP tools', () => {
  it('follow the media on places, not the old submissions table', async () => {
    const before = photosIn((await callTool('queue_counts')).by_type_and_status);
    await client.query(
      `INSERT INTO poi_media (poi_id, media_type, image_server_asset_id, youtube_url, moderation_status) VALUES
         ($1, 'image', 'photo-counts-1', NULL, 'pending'),
         ($1, 'youtube', NULL, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'pending'),
         ($1, 'image', 'photo-counts-2', NULL, 'published')`,
      [POI_ID]
    );
    await client.query(`INSERT INTO photo_submissions (poi_id, moderation_status) VALUES ($1, 'pending')`, [POI_ID]);

    const queue = await callTool('queue_counts');
    const photos = photosIn(queue.by_type_and_status);
    expect(photos.pending).toBe((before.pending || 0) + 2);
    expect(photos.published).toBe((before.published || 0) + 1);
    expect(photosIn((await callTool('stats_content')).by_status)).toEqual(photos);

    const page = await getQueue(transaction, { status: 'pending' });
    expect(photos.pending).toBe(page.typeCounts.photo);
    expect(photos.pending).toBe(await getPendingCount(transaction, 'photo'));
    const pending = queue.by_type_and_status.filter((row) => row.moderation_status === 'pending');
    expect(pending.reduce((sum, row) => sum + Number(row.count), 0)).toBe(queue.pending_total);
  });
});
