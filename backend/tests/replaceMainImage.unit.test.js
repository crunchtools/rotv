/**
 * POST /api/admin/pois/:id/image and /image-base64 replace a place's main image:
 * the new file is uploaded FIRST, so a failed upload leaves the old photo in
 * place, and the old file that is deleted is the one the database holds, never
 * an older gallery photo the image server still calls primary.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const imageServer = vi.hoisted(() => ({
  initialized: true,
  uploadImage: vi.fn(),
  deleteAsset: vi.fn(),
  getPrimaryAsset: vi.fn()
}));
vi.mock('../services/imageServerClient.js', () => ({ default: imageServer }));

const { createAdminRouter } = await import('../routes/admin.js');

const PLACE = 6;
const NEW_ASSET = '99';
const DB_PRIMARY = '20';   // what poi_media says is primary
const GALLERY = 10;        // an older gallery photo the image server still calls primary

// The asset ids poi_media holds as role='primary' for this place.
let dbPrimary;
let poiName;

const client = { query: vi.fn(async () => ({ rows: [] })), release: vi.fn() };
const pool = {
  query: vi.fn(async (sql, params) => {
    if (sql.includes('FROM pois')) {
      return { rows: params[0] === String(PLACE) ? [{ id: PLACE, name: poiName }] : [] };
    }
    if (/FROM poi_media/.test(sql) && /role = 'primary'/.test(sql)) {
      return { rows: dbPrimary.map(asset_id => ({ asset_id })) };
    }
    return { rows: [] };
  }),
  connect: vi.fn(async () => client)
};

const app = express();
app.use(express.json({ limit: '15mb' }));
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
  dbPrimary = [DB_PRIMARY];
  poiName = 'Test Place';
  imageServer.uploadImage.mockResolvedValue({ success: true, assetId: NEW_ASSET });
  imageServer.deleteAsset.mockResolvedValue({ success: true });
  imageServer.getPrimaryAsset.mockResolvedValue(null);
});

const postImage = (place = PLACE) =>
  request(app)
    .post(`/api/admin/pois/${place}/image`)
    .attach('image', Buffer.from('fake-image-bytes'), { filename: 'photo.jpg', contentType: 'image/jpeg' });

const postBase64 = (place = PLACE, body) =>
  request(app)
    .post(`/api/admin/pois/${place}/image-base64`)
    .send(body ?? { imageData: Buffer.from('fake-image-bytes').toString('base64'), mimeType: 'image/jpeg' });

describe('replacing a place\'s main image (multipart)', () => {
  it('uploads the new file, then deletes the OLD primary the database holds', async () => {
    const res = await postImage();
    expect(res.status).toBe(200);
    expect(res.body.image_server_asset_id).toBe(NEW_ASSET);
    // New file saved before anything was deleted.
    expect(imageServer.uploadImage).toHaveBeenCalledTimes(1);
    expect(imageServer.deleteAsset.mock.calls).toEqual([[DB_PRIMARY]]);
  });

  it('deletes the database\'s primary, never the gallery photo the image server calls primary', async () => {
    imageServer.getPrimaryAsset.mockResolvedValue({ id: GALLERY });
    const res = await postImage();
    expect(res.status).toBe(200);
    expect(imageServer.deleteAsset).toHaveBeenCalledWith(DB_PRIMARY);
    expect(imageServer.deleteAsset).not.toHaveBeenCalledWith(String(GALLERY));
    expect(imageServer.deleteAsset).not.toHaveBeenCalledWith(GALLERY);
  });

  it('keeps the old photo when the upload fails, deleting nothing', async () => {
    imageServer.getPrimaryAsset.mockResolvedValue({ id: Number(DB_PRIMARY) });
    imageServer.uploadImage.mockResolvedValue({ success: false, error: 'upstream 500' });
    const res = await postImage();
    expect([res.status, res.body.success]).toEqual([502, undefined]);
    expect(imageServer.deleteAsset).not.toHaveBeenCalled();
  });

  it('keeps the old photo when the upload throws, deleting nothing', async () => {
    imageServer.getPrimaryAsset.mockResolvedValue({ id: Number(DB_PRIMARY) });
    imageServer.uploadImage.mockRejectedValue(new Error('network down'));
    const res = await postImage();
    expect(res.status).toBe(502);
    expect(imageServer.deleteAsset).not.toHaveBeenCalled();
  });

  it('still succeeds when deleting the old file throws: the new photo already stands', async () => {
    imageServer.deleteAsset.mockRejectedValue(new Error('network down'));
    const res = await postImage();
    expect(res.status).toBe(200);
    expect(res.body.image_server_asset_id).toBe(NEW_ASSET);
  });

  it('still succeeds when the cleanup rejects with a non-Error value', async () => {
    imageServer.deleteAsset.mockRejectedValue(null);
    const res = await postImage();
    expect(res.status).toBe(200);
    expect(res.body.image_server_asset_id).toBe(NEW_ASSET);
  });

  it('answers 404 for a place that does not exist', async () => {
    const res = await postImage(7);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('POI not found');
  });
});

describe('replacing a place\'s main image (base64)', () => {
  it('uploads the new file, then deletes the OLD primary the database holds', async () => {
    const res = await postBase64();
    expect(res.status).toBe(200);
    expect(res.body.image_server_asset_id).toBe(NEW_ASSET);
    expect(imageServer.deleteAsset.mock.calls).toEqual([[DB_PRIMARY]]);
  });

  it('keeps the old photo when the upload fails, deleting nothing', async () => {
    imageServer.getPrimaryAsset.mockResolvedValue({ id: Number(DB_PRIMARY) });
    imageServer.uploadImage.mockResolvedValue({ success: false, error: 'upstream 500' });
    const res = await postBase64();
    expect([res.status, res.body.success]).toEqual([502, undefined]);
    expect(imageServer.deleteAsset).not.toHaveBeenCalled();
  });

  it('answers 400 when no image data is provided', async () => {
    const res = await postBase64(PLACE, { mimeType: 'image/jpeg' });
    expect(res.status).toBe(400);
  });
});
