/**
 * What a signed-out visitor is shown for a place's photos and videos, kept for
 * five minutes. Anything that changes a poi_media row must drop its place here,
 * or visitors keep seeing the old answer until it expires.
 */
const mosaicCache = new Map();
const MOSAIC_CACHE_TTL = 5 * 60 * 1000;

const keyFor = (poiId) => `poi:${poiId}`;

/**
 * @param {number|string} poiId
 * @returns {object|null} The cached /api/pois/:id/media response, if still fresh
 */
export function getMosaicFromCache(poiId) {
  const cached = mosaicCache.get(keyFor(poiId));
  return cached && Date.now() < cached.expires ? cached.data : null;
}

/**
 * @param {number|string} poiId
 * @param {object} mosaicPayload
 */
export function setMosaicCache(poiId, mosaicPayload) {
  mosaicCache.set(keyFor(poiId), { data: mosaicPayload, expires: Date.now() + MOSAIC_CACHE_TTL });
}

/** @param {number|string} poiId */
export function invalidateMosaicCache(poiId) {
  mosaicCache.delete(keyFor(poiId));
}
