/** What a media admin is offered on a place and in the queue, and what others are not. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const auth = { user: null };
vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../utils/analytics', () => ({ track: vi.fn() }));
vi.mock('./GeneralSettings', () => ({ default: () => <p>general settings</p> }));
vi.mock('./McpSettings', () => ({ default: () => null }));

const { default: Mosaic } = await import('./Mosaic');
const { default: Lightbox } = await import('./Lightbox');
const { default: ModerationInbox } = await import('./ModerationInbox');
const { default: UserSettings } = await import('./UserSettings');

const mediaAdmin = { id: 5, role: 'media_admin', isAdmin: false };
const admin = { id: 1, role: 'admin', isAdmin: true };
const viewer = { id: 6, role: 'viewer', isAdmin: false };
const poiAdmin = { id: 8, role: 'poi_admin', isAdmin: false };

const MEDIA = [
  { id: 11, media_type: 'image', role: 'primary', caption: 'Lock 28', moderation_status: 'published', thumbnail_url: '/t/11', medium_url: '/m/11', full_url: '/f/11' },
  { id: 12, media_type: 'video', role: 'gallery', caption: null, moderation_status: 'published', thumbnail_url: '/t/12', medium_url: '/m/12', full_url: '/f/12' },
  { id: 13, media_type: 'youtube', role: 'gallery', caption: 'Tour', moderation_status: 'published', thumbnail_url: '/t/13', medium_url: '/m/13', embed_url: 'https://www.youtube-nocookie.com/embed/x' }
];

const json = (body) => ({ ok: true, status: 200, json: async () => body });
let queueItems;

beforeEach(() => {
  auth.user = mediaAdmin;
  queueItems = [];
  Element.prototype.scrollTo = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (url.startsWith('/api/admin/moderation/queue')) {
      return json({ items: queueItems, total: queueItems.length, typeCounts: { news: 0, event: 0, photo: queueItems.length } });
    }
    if (url.endsWith('/media')) return json({ all_media: MEDIA });
    return json([]);
  }));
});

afterEach(cleanup);

describe('media controls on a place', () => {
  it.each([['a media admin', mediaAdmin], ['a full admin', admin]])('offers %s adding and editing beside the photos', (_who, user) => {
    render(<Mosaic media={MEDIA} poiId={4} user={user} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit or Remove (3)' }));
    expect(screen.getByRole('button', { name: 'Edit Caption' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete this image' })).toBeTruthy();
    cleanup();

    render(<Mosaic media={MEDIA} poiId={4} user={user} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add Photo/Video' }));
    expect(screen.getByRole('button', { name: /YouTube/ })).toBeTruthy();
  });

  it.each([['a viewer', viewer], ['a POI admin', poiAdmin], ['a visitor', null]])('offers %s none of it', (_who, user) => {
    render(<Mosaic media={MEDIA} poiId={4} user={user} />);
    expect(screen.queryByRole('button', { name: /Edit or Remove|Add Photo/ })).toBeNull();
    cleanup();
    render(<Lightbox media={MEDIA} poiId={4} user={user} onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: /Edit Caption|Delete this|Set as primary/ })).toBeNull();
  });

  it.each([[0, 'image'], [1, 'video'], [2, 'video']])('edits the caption of item %i', async (index, noun) => {
    const onMediaUpdate = vi.fn();
    const onClose = vi.fn();
    render(<Lightbox media={MEDIA} initialIndex={index} poiId={4} user={mediaAdmin} onClose={onClose} onMediaUpdate={onMediaUpdate} />);
    expect(screen.getByRole('button', { name: `Delete this ${noun}` })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Caption' }));
    const field = screen.getByRole('textbox', { name: 'Caption' });
    fireEvent.change(field, { target: { value: ' Deep Lock Quarry ' } });
    fireEvent.keyDown(field, { key: 'ArrowRight' });
    expect(screen.getByRole('textbox', { name: 'Caption' }).value).toBe(' Deep Lock Quarry ');
    fireEvent.click(screen.getByRole('button', { name: 'Save Caption' }));

    await waitFor(() => expect(onMediaUpdate).toHaveBeenCalled());
    const [url, options] = fetch.mock.calls.find(([, o]) => o?.method === 'PATCH');
    expect(url).toBe(`/api/admin/poi-media/${MEDIA[index].id}`);
    expect(JSON.parse(options.body)).toEqual({ caption: 'Deep Lock Quarry' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('the media admin queue', () => {
  it('has a settings tab only when there is a queue to show', () => {
    const { rerender } = render(<UserSettings user={viewer} />);
    expect(screen.queryByRole('button', { name: /Moderation/ })).toBeNull();
    rerender(<UserSettings user={mediaAdmin} moderation={<p>the queue</p>} moderationCount={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Moderation (2)' }));
    expect(screen.getByText('the queue')).toBeTruthy();
  });

  it('offers media only; a full admin keeps news and events', async () => {
    render(<ModerationInbox mediaOnly />);
    await screen.findByText('No pending items.');
    expect(fetch.mock.calls.some(([url]) => url.includes('/moderation/queue?') && url.includes('type=photo'))).toBe(true);
    expect(screen.queryByRole('button', { name: /\+ Create|News|Events|Newsletter/ })).toBeNull();
    cleanup();

    render(<ModerationInbox />);
    await screen.findByText('No pending items.');
    expect(screen.getByRole('button', { name: '+ Create' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'News' })).toBeTruthy();
  });

  it('opens the waiting photo itself, with its place named and the controls on it', async () => {
    queueItems = [{ id: 99, content_type: 'photo', media_type: 'image', image_server_asset_id: 'abc', poi_id: 4,
      poi_name: 'Boston Station', title: 'image #99', description: 'Porch', moderation_status: 'pending', role: 'gallery' }];
    render(<ModerationInbox mediaOnly />);
    expect(await screen.findByText('Boston Station')).toBeTruthy();
    fireEvent.click(screen.getByAltText('image #99'));

    expect((await screen.findByAltText('Porch')).getAttribute('src')).toBe('/api/assets/abc/original');
    expect(screen.getByRole('button', { name: 'Delete this image' })).toBeTruthy();
  });
});
