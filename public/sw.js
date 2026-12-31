const CACHE_NAME = 'word-nest-shell-v3';
const APP_PAGES = ['./home.html', './index.html', './notes.html', './settings.html'];

async function cacheResource(cache, resource, visited) {
  const url = new URL(resource, self.location.href);
  if (url.origin !== self.location.origin || visited.has(url.href)) return;
  visited.add(url.href);

  let response;
  try {
    response = await fetch(url.href);
  } catch {
    return;
  }
  if (!response.ok) return;
  await cache.put(url.href, response.clone());

  const contentType = response.headers.get('content-type') || '';
  const content = await response.text();
  const references = [];
  if (contentType.includes('text/html')) {
    for (const match of content.matchAll(/(?:src|href)=["']([^"']+)["']/g)) references.push(match[1]);
  } else if (contentType.includes('javascript')) {
    const imports = /(?:import|export)\s*(?:[^'"]*?\s+from\s*)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;
    for (const match of content.matchAll(imports)) references.push(match[1] || match[2]);
  } else if (contentType.includes('text/css')) {
    for (const match of content.matchAll(/url\(["']?([^"')]+)["']?\)/g)) references.push(match[1]);
  }

  await Promise.all(references.map(reference =>
    cacheResource(cache, reference, visited).catch(() => {})
  ));
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      const visited = new Set();
      await Promise.all(APP_PAGES.map(page => cacheResource(cache, page, visited)));
    })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('word-nest-shell-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      return response;
    }).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      return await cache.match(request, { ignoreSearch: true, ignoreVary: true }) || cache.match('./index.html', { ignoreVary: true });
    }));
    return;
  }

  event.respondWith(caches.match(request, { ignoreVary: true }).then(cached => cached || fetch(request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
    }
    return response;
  })));
});