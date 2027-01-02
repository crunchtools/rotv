import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import useModeration from './useModeration';
import { fetchResponse } from '../test/fetchResponse';

let fetchMock;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

// Route the mount /api/pois load to [] and every other call (the moderation
// POST) to `actionResponse`, then render and wait for the mount fetch.
async function renderModeration(actionResponse) {
  fetchMock.mockImplementation((url) => {
    if (url === '/api/pois') return Promise.resolve(fetchResponse([]));
    return Promise.resolve(actionResponse);
  });
  const hook = renderHook(() => useModeration());
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/pois', expect.anything()));
  return hook;
}

describe('useModeration refusal handling', () => {
  it('shows an error when approve is refused by the server', async () => {
    const { result } = await renderModeration(fetchResponse({ error: 'Item already moderated' }, { status: 500 }));

    await act(async () => { await result.current.handleApprove('news', 1, {}); });

    expect(result.current.notification).not.toBeNull();
    expect(result.current.notification.type).toBe('error');
    expect(result.current.notification.message).toContain('Item already moderated');
  });

  it('shows an error when reject is refused by the server', async () => {
    const { result } = await renderModeration(fetchResponse({ error: 'Cannot reject' }, { status: 400 }));

    await act(async () => { await result.current.handleReject('news', 2, {}); });

    expect(result.current.notification).not.toBeNull();
    expect(result.current.notification.type).toBe('error');
    expect(result.current.notification.message).toContain('Cannot reject');
  });

  it('shows an error when requeue is refused by the server', async () => {
    const { result } = await renderModeration(fetchResponse({ error: 'Cannot requeue' }, { status: 502 }));

    await act(async () => { await result.current.handleRequeue('event', 3); });

    expect(result.current.notification).not.toBeNull();
    expect(result.current.notification.type).toBe('error');
    expect(result.current.notification.message).toContain('Cannot requeue');
  });

  it('shows an error when bulk approve is refused by the server', async () => {
    const { result } = await renderModeration(fetchResponse({ error: 'bulk failed' }, { status: 500 }));

    await act(async () => { result.current.toggleSelect('news', 1); });
    await act(async () => { await result.current.handleBulkApprove([]); });

    expect(result.current.notification).not.toBeNull();
    expect(result.current.notification.type).toBe('error');
    expect(result.current.notification.message).toContain('bulk failed');
  });

  it('shows a success notification when approve succeeds', async () => {
    const { result } = await renderModeration(fetchResponse({ success: true }, { status: 200 }));

    await act(async () => { await result.current.handleApprove('news', 1, {}); });

    expect(result.current.notification).not.toBeNull();
    expect(result.current.notification.type).toBe('success');
  });
});
