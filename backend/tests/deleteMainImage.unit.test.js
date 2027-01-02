/**
 * DELETE /api/admin/pois/:id/image removes the main image the database holds,
 * whatever the image server calls primary, and never claims a delete that did
 * not happen.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const imageServer = vi.hoisted(() => ({
  initialized: true,
  getPrimaryAsset: vi.fn(),
  deleteAsset: vi.fn()
}));
vi.mock('../services/imageServerClient.js', () => ({ default: imageServer }));

const { createAdminRouter } = await import('../routes/admin.js');
const { getMosaicFromCache, setMosaicCache } = await import('../utils/mosaicCache.js');

const PLACE = 6;
const MAIN = { role: 'primary', asset_id: '20' };
const GALLERY = { role: 'gallery', asset_id: '10' };

// The place's poi_media rows that have a file on the image server.
let media;
const pool = {
  query: vi.fn(async (sql, params) => {
    if (sql.includes('FROM pois')) {
      return { rows: params[0] === String(PLACE) ? [{ id: PLACE, has_primary_image: media.length > 0 }] : [] };
    }
    if (/^\s*DELETE FROM poi_media/.test(sql)) media = media.filter(row => row.asset_id !== params[1]);
    return { rows: [...media] };
  })
};

const app = express();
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
  media = [GALLERY, MAIN];
  imageServer.getPrimaryAsset.mockResolvedValue(null);
  imageServer.deleteAsset.mockResolvedValue({ success: true });
  setMosaicCache(PLACE, { all_media: [] });
});

const deleteMainImage = (place = PLACE) => request(app).delete(`/api/admin/pois/${place}/image`);

describe('deleting a place\'s main image', () => {
  it('removes the one the database holds when the image server reports no primary', async () => {
    expect((await deleteMainImage()).status).toBe(200);
    expect(media).toEqual([GALLERY]);
    expect(imageServer.deleteAsset.mock.calls).toEqual([[MAIN.asset_id]]);
    expect(getMosaicFromCache(PLACE)).toBeNull();
  });

  it('leaves a former main image, now in the gallery, that the image server still calls primary', async () => {
    imageServer.getPrimaryAsset.mockResolvedValue({ id: Number(GALLERY.asset_id) });
    expect((await deleteMainImage()).status).toBe(200);
    expect(media).toEqual([GALLERY]);
    expect(imageServer.deleteAsset.mock.calls).toEqual([[MAIN.asset_id]]);

    // Asked again, the place has no main image left.
    expect((await deleteMainImage()).status).toBe(404);
    expect(media).toEqual([GALLERY]);
    expect(imageServer.deleteAsset).toHaveBeenCalledTimes(1);
  });

  it('removes one only the image server knows', async () => {
    media = [];
    imageServer.getPrimaryAsset.mockResolvedValue({ id: 30 });
    expect((await deleteMainImage()).status).toBe(200);
    expect(imageServer.deleteAsset.mock.calls).toEqual([['30']]);
  });

  it.each([
    ['only gallery photos', [GALLERY]],
    ['no photos', []]
  ])('answers 404 for a place with %s', async (_what, rows) => {
    media = rows;
    const answer = await deleteMainImage();
    expect([answer.status, answer.body.error]).toEqual([404, 'Place has no main image']);
    expect(media).toEqual(rows);
    expect(imageServer.deleteAsset).not.toHaveBeenCalled();
  });

  it('answers with an error and keeps the row when the image server cannot delete the file', async () => {
    imageServer.deleteAsset.mockResolvedValue({ success: false, error: 'Delete failed: 500' });
    const answer = await deleteMainImage();
    expect([answer.status, answer.body.success]).toEqual([502, undefined]);
    expect(media).toEqual([GALLERY, MAIN]);
  });

  it('answers 404 for a place that does not exist', async () => {
    expect((await deleteMainImage(7)).body.error).toBe('POI not found');
  });
});
