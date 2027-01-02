/**
 * The admin photo routes say so when the image server does not do what was
 * asked, and leave the place's media as it was. imageServerClient reports a
 * failure in its answer; it does not throw.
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
const PHOTO = { id: 41, poi_id: PLACE, image_server_asset_id: '20' };
const LINK = { id: 42, poi_id: PLACE, image_server_asset_id: null };

// Writes to poi_media, in order, as "DELETE" or "INSERT".
let writes;
const query = vi.fn(async (sql, params) => {
  const write = /^\s*(DELETE|INSERT)\b.*poi_media/.exec(sql);
  if (write) writes.push(write[1]);
  if (sql.includes('FROM pois')) return { rows: [{ id: PLACE, name: 'Deep Lock Quarry' }] };
  return { rows: [PHOTO, LINK].filter(row => String(row.id) === String(params?.[0])) };
});
const pool = { query, connect: async () => ({ query, release: vi.fn() }) };

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.isAuthenticated = () => true;
  req.user = { id: 1, email: 'admin@example.com', is_admin: true };
  next();
});
app.use('/api/admin', createAdminRouter(pool));

// The test environment may let every request in as admin; use the user above.
const bypass = process.env.BYPASS_AUTH;
beforeAll(() => { delete process.env.BYPASS_AUTH; });
afterAll(() => { if (bypass !== undefined) process.env.BYPASS_AUTH = bypass; });

beforeEach(() => {
  vi.clearAllMocks();
  writes = [];
  imageServer.initialized = true;
  imageServer.getPrimaryAsset.mockResolvedValue(null);
  imageServer.deleteAsset.mockResolvedValue({ success: true });
  imageServer.uploadImage.mockResolvedValue({ success: true, assetId: 'new' });
  setMosaicCache(PLACE, { all_media: [] });
});

const image = `/api/admin/pois/${PLACE}/image`;
const UPLOADS = [
  ['a file', () => request(app).post(image).attach('image', Buffer.from('x'), { filename: 'a.jpg', contentType: 'image/jpeg' })],
  ['base64', () => request(app).post(`${image}-base64`).send({ imageData: 'eA==', mimeType: 'image/jpeg' })]
];

describe.each(UPLOADS)('uploading a main image as %s', (_how, upload) => {
  it.each([
    ['refuses it', () => imageServer.uploadImage.mockResolvedValue({ success: false, error: 'Upload failed: 500' })],
    ['breaks off', () => imageServer.uploadImage.mockRejectedValue(new Error('socket hang up'))],
    ['is not configured', () => { imageServer.initialized = false; }]
  ])('answers with an error when the image server %s', async (_what, arrange) => {
    arrange();
    const answer = await upload();
    expect([answer.status, answer.body]).toEqual([502, { error: 'The image server could not save the image' }]);
    expect(writes).toEqual([]);
  });

  it('succeeds when the image server takes it', async () => {
    const answer = await upload();
    expect([answer.status, answer.body.image_server_asset_id]).toEqual([200, 'new']);
    expect(writes).toEqual(['DELETE', 'INSERT']);
  });
});

describe('deleting a photo permanently', () => {
  const remove = ({ id }) => request(app).delete(`/api/admin/poi-media/${id}?permanent=true`);

  it('answers with an error and keeps the row when the image server cannot delete the file', async () => {
    imageServer.deleteAsset.mockResolvedValue({ success: false, error: 'Delete failed: 500' });
    const answer = await remove(PHOTO);
    expect([answer.status, answer.body]).toEqual([502, { error: 'The image server could not delete the file' }]);
    expect(writes).toEqual([]);
    expect(getMosaicFromCache(PLACE)).not.toBeNull();
  });

  it('removes the row once the file is gone', async () => {
    expect((await remove(PHOTO)).status).toBe(200);
    expect(imageServer.deleteAsset.mock.calls).toEqual([['20']]);
    expect(writes).toEqual(['DELETE']);
    expect(getMosaicFromCache(PLACE)).toBeNull();
  });

  it('does not ask the image server about a video link', async () => {
    expect((await remove(LINK)).status).toBe(200);
    expect(imageServer.deleteAsset).not.toHaveBeenCalled();
    expect(writes).toEqual(['DELETE']);
  });
});
