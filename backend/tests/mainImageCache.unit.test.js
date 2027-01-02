/**
 * Replacing or deleting a place's main image shows to visitors at once: the
 * routes drop that place's cached media once the database has changed.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const imageServer = vi.hoisted(() => ({
  initialized: true,
  getPrimaryAsset: vi.fn(),
  deleteAsset: vi.fn(),
  uploadImage: vi.fn()
}));
vi.mock('../services/imageServerClient.js', () => ({ default: imageServer }));

const { createAdminRouter } = await import('../routes/admin.js');
const { getMosaicFromCache, setMosaicCache } = await import('../utils/mosaicCache.js');

const PLACE = 6;
const OTHER_PLACE = 7;
const OLD_ANSWER = { mosaic: [], all_media: [{ id: 1, asset_id: 'old' }], total_count: 1 };

// Whether visitors' cached answer was still there when each write to poi_media ran.
let cachedDuringWrite;
const query = vi.fn(async (sql) => {
  if (/^\s*(DELETE FROM|INSERT INTO) poi_media/.test(sql)) cachedDuringWrite.push(getMosaicFromCache(PLACE) !== null);
  return { rows: sql.includes('FROM pois') ? [{ id: PLACE, name: 'Deep Lock Quarry', has_primary_image: true }] : [] };
});
const release = vi.fn();
const connect = vi.fn(async () => ({ query, release }));
const pool = { query, connect };

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.isAuthenticated = () => true;
  req.user = { id: 1, email: 'admin@example.org', is_admin: true };
  next();
});
app.use('/api/admin', createAdminRouter(pool));

// The test environment may let every request in as admin; use the user above.
const bypass = process.env.BYPASS_AUTH;
beforeAll(() => { delete process.env.BYPASS_AUTH; });
afterAll(() => { if (bypass !== undefined) process.env.BYPASS_AUTH = bypass; });

beforeEach(() => {
  vi.clearAllMocks();
  cachedDuringWrite = [];
  imageServer.getPrimaryAsset.mockResolvedValue({ id: 'old' });
  imageServer.deleteAsset.mockResolvedValue({ success: true });
  imageServer.uploadImage.mockResolvedValue({ success: true, assetId: 'new' });
  setMosaicCache(PLACE, OLD_ANSWER);
  setMosaicCache(OTHER_PLACE, OLD_ANSWER);
});

const url = `/api/admin/pois/${PLACE}/image`;

describe('a place\'s main image', () => {
  it.each([
    ['uploading a file', () => request(app).post(url).attach('image', Buffer.from('x'), { filename: 'a.jpg', contentType: 'image/jpeg' })],
    ['uploading base64', () => request(app).post(`${url}-base64`).send({ imageData: 'eA==', mimeType: 'image/jpeg' })],
    ['deleting it', () => request(app).delete(url)]
  ])('is refreshed for visitors by %s', async (_how, send) => {
    expect((await send()).status).toBe(200);
    expect(getMosaicFromCache(PLACE)).toBeNull();
    expect(getMosaicFromCache(OTHER_PLACE)).toEqual(OLD_ANSWER);
    // Cleared after the write, so a visit in between cannot put the old answer back.
    expect(cachedDuringWrite.length).toBeGreaterThan(0);
    expect(cachedDuringWrite).not.toContain(false);
    expect(release).toHaveBeenCalledTimes(connect.mock.calls.length);
  });
});
