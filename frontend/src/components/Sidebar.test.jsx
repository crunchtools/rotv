/** Saving a place whose main photo was changed: a photo the server did not change is not a save. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../utils/analytics', () => ({ track: vi.fn(), trackerVehicle: vi.fn() }));
vi.mock('./ImageUploader', () => ({
  default: ({ pendingImage, onPendingImageChange }) => (
    <>
      <button onClick={() => onPendingImageChange({ deleted: true })}>Delete photo</button>
      <button onClick={() => onPendingImageChange({ data: 'eA==', mimeType: 'image/png' })}>Pick photo</button>
      <p>{pendingImage ? 'photo change waiting' : 'no photo change'}</p>
    </>
  )
}));
vi.mock('./sidebar/EditView', () => ({ default: ({ onSave, saving }) => <button onClick={onSave} disabled={saving}>Save</button> }));
vi.mock('./sidebar/ReadOnlyView', () => ({ default: () => null }));

const { default: Sidebar } = await import('./Sidebar');

const admin = { id: 1, role: 'admin', isAdmin: true };
const place = { id: 6, name: 'Deep Lock Quarry', poi_roles: ['point'], has_primary_image: true };
const trail = { id: 7, name: 'Towpath Trail', poi_roles: ['trail'], has_primary_image: true };

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
const notJson = { ok: false, status: 504, json: async () => JSON.parse('<html>') };
let photoAnswer;
let onPoiUpdate;

beforeEach(() => {
  onPoiUpdate = vi.fn();
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (/\/image(-base64)?$/.test(url)) return photoAnswer;
    if (options?.method === 'PUT') return answer(200, JSON.parse(options.body));
    return answer(200, []);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const requests = () => fetch.mock.calls.filter(([, o]) => o?.method).map(([url, o]) => `${o.method} ${url}`);

async function save(poi, change) {
  render(
    <MemoryRouter>
      <Sidebar poi={poi} isLinearPoi={poi === trail} isAdmin mayEditPlaces editMode user={admin} onPoiUpdate={onPoiUpdate} onClose={() => {}} />
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByRole('button', { name: change }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

describe.each([
  ['place', place, '/api/admin/destinations/6'],
  ['trail', trail, '/api/admin/linear-features/7']
])('saving a %s with a changed photo', (_kind, poi, saveUrl) => {
  const image = `/api/admin/pois/${poi.id}/image`;

  it.each([
    ['Delete photo', `DELETE ${image}`, answer(502, { error: 'The image server could not delete the image' }), 'The image server could not delete the image'],
    ['Pick photo', `POST ${image}-base64`, answer(502, { error: 'The image server could not save the image' }), 'The image server could not save the image'],
    ['Pick photo', `POST ${image}-base64`, answer(404, { error: 'POI not found' }), 'POI not found'],
    ['Delete photo', `DELETE ${image}`, notJson, 'Failed to delete the image (HTTP 504)']
  ])('%s: shows the error and keeps the change to try again', async (change, sent, failure, message) => {
    photoAnswer = failure;
    await save(poi, change);
    await waitFor(() => expect(alert).toHaveBeenCalledWith(`Error saving: ${message}`));
    expect(requests()).toEqual([sent]);
    expect(screen.getByText('photo change waiting')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(false));
  });

  it.each([
    ['Delete photo', `DELETE ${image}`, answer(200, { success: true })],
    ['Delete photo', `DELETE ${image}`, answer(404, { error: 'Place has no main image' })],
    ['Pick photo', `POST ${image}-base64`, answer(200, { success: true })]
  ])('%s: goes on to save the rest', async (change, sent, success) => {
    photoAnswer = success;
    await save(poi, change);
    await waitFor(() => expect(requests()).toEqual([sent, `PUT ${saveUrl}`]));
    await waitFor(() => expect(onPoiUpdate).toHaveBeenCalled());
    expect(alert).not.toHaveBeenCalled();
  });
});
