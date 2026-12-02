// Shared helpers for Playwright-driven UI integration tests.

// The ThumbnailCarousel only mounts after the user navigates between POIs
// (Sidebar.jsx gates it on `hasNavigatedPoi`, set true on the first swipe/chevron
// navigation) — opening a POI no longer shows it on first paint. Simulate a
// horizontal swipe on the open sidebar to trigger navigation so the carousel
// renders. Tries "next" first, then "prev" in case the open POI is at the start
// of the navigation list. Returns true once the carousel is present.
export async function showCarouselViaSwipe(page) {
  const swipe = (direction) => page.evaluate((dir) => {
    const el = document.querySelector('.sidebar');
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const y = Math.round(rect.top + Math.min(rect.height / 2, 200));
    const startX = dir === 'next' ? 260 : 110;
    const endX = dir === 'next' ? 110 : 260;
    const midX = Math.round((startX + endX) / 2);
    const mk = (x) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
    const send = (type, x, list) => el.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true,
      touches: list, targetTouches: list, changedTouches: [mk(x)],
    }));
    send('touchstart', startX, [mk(startX)]);
    send('touchmove', midX, [mk(midX)]);
    send('touchend', endX, []);
  }, direction);

  // Fix: a swipe does nothing until the map has settled and reported which
  // places are in view, so one early swipe was a race; keep trying (PR #737 review)
  for (let attempt = 0; attempt < 8; attempt++) {
    await swipe(attempt % 2 === 0 ? 'next' : 'prev');
    await page.waitForTimeout(500);
    if (await page.locator('.thumbnail-carousel').count() > 0) return true;
  }
  // Say what the page looked like; "selector timed out" alone explains nothing.
  const state = await page.evaluate(() => ({
    sidebar: document.querySelector('.sidebar')?.className,
    place: document.querySelector('.sidebar-header h2')?.textContent,
    inView: document.querySelector('.map-poi-count')?.textContent,
    width: window.innerWidth
  }));
  console.warn('[uiHelpers] No carousel after swiping:', JSON.stringify(state));
  return false;
}

/**
 * For openPoiViaPermalink's `accept`: the opened place has at least one other
 * place in view once the map settles. Swiping between places needs a neighbor;
 * a place alone on screen has nowhere to swipe to.
 * @param {import('playwright').Page} page
 * @returns {Promise<boolean>}
 */
export async function hasNeighborInView(page) {
  try {
    await page.waitForFunction(() => {
      const count = parseInt(document.querySelector('.map-poi-count')?.textContent, 10);
      return count >= 2 && !document.querySelector('.leaflet-zoom-anim');
    }, null, { timeout: 4000 });
    return true;
  } catch (err) {
    if (err.name === 'TimeoutError') return false;
    throw err;
  }
}

/**
 * Open a POI's sidebar via its bare-path permalink (/<slug>). Clicking a map
 * marker is unreliable: the first marker may be a cluster, or the map may still
 * be fitting bounds when the click lands, so the sidebar never opens. A given
 * slug may not resolve (e.g. POI not in the loaded set), so try up to 15
 * candidates until the sidebar opens.
 * @param {import('playwright').Page} page
 * @param {string} baseUrl - app origin, e.g. http://localhost:8080
 * @param {object} [opts]
 * @param {(poi: object) => boolean} [opts.filter] - narrows the candidate POIs
 * @param {(page: import('playwright').Page) => Promise<boolean>} [opts.accept] - checks the opened sidebar
 * @returns {Promise<object|null>} the opened POI, or null if none resolve
 */
export async function openPoiViaPermalink(page, baseUrl, { filter = () => true, accept = async () => true } = {}) {
  const res = await fetch(`${baseUrl}/api/destinations`);
  // Fix: /api/destinations redirects to /api/pois, which always returns an array (PR #678 review)
  const list = (await res.json()).filter(filter);
  for (const poi of list.slice(0, 15)) {
    // Slug must match frontend/src/App.jsx generateSlug so the permalink resolves.
    const slug = (poi.name || '').toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    await page.goto(`${baseUrl}/${slug}`, { waitUntil: 'networkidle' });
    try {
      await page.waitForSelector('.sidebar.open', { timeout: 5000 });
    } catch (err) {
      // Fix: only a selector timeout means this slug missed; surface anything else (PR #678 review)
      if (err.name === 'TimeoutError') continue;
      throw err;
    }
    if (await accept(page)) return poi;
  }
  return null;
}

/**
 * Click a map marker that is in the viewport and on top at its own center.
 * The first marker can sit under a neighbour or the phone's bottom nav, so
 * `.first().click()` timed out with "intercepts pointer events" (a2203).
 * Waits for the map to stop animating; skips clusters, which zoom, not open.
 * @param {import('playwright').Page} page
 * @returns {Promise<void>}
 */
export async function clickUnobstructedMarker(page) {
  const handle = await page.waitForFunction(() => {
    if (document.querySelector('.leaflet-zoom-anim')) return null;
    const markers = [...document.querySelectorAll('.leaflet-marker-icon')];
    const i = markers.findIndex(m => {
      if (m.classList.contains('marker-cluster')) return false;
      const r = m.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
      return document.elementFromPoint(x, y) === m;
    });
    // waitForFunction wants a truthy value, and index 0 is not
    return i >= 0 ? { i } : null;
  }, null, { timeout: 10000 });
  const { i } = await handle.jsonValue();
  await page.locator('.leaflet-marker-icon').nth(i).click();
}
