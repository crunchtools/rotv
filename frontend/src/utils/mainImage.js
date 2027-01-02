/**
 * Send the main-image change an admin picked in the editor.
 *
 * @param {number} poiId
 * @param {{deleted: true} | {data: string, mimeType: string} | null} pendingImage -
 *   What ImageUploader handed over: a delete, a base64 image, or nothing to send.
 * @returns {Promise<void>} Rejects, with a message to show the admin, if the server
 *   did not make the change. A delete answered 404 resolves: the place has no main
 *   image, which is what was asked for.
 */
export async function saveMainImage(poiId, pendingImage) {
  if (!pendingImage) return;

  const url = `/api/admin/pois/${poiId}/image`;
  const response = pendingImage.deleted
    ? await fetch(url, { method: 'DELETE', credentials: 'include' })
    : await fetch(`${url}-base64`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: pendingImage.data, mimeType: pendingImage.mimeType })
    });
  if (response.ok || (pendingImage.deleted && response.status === 404)) return;

  const failure = await response.json().catch(err => {
    // A proxy in front of the server answers in HTML.
    console.warn('The main image was refused without a JSON reason:', err);
    return {};
  });
  throw new Error(failure.error || `Failed to ${pendingImage.deleted ? 'delete' : 'upload'} the image (HTTP ${response.status})`);
}
