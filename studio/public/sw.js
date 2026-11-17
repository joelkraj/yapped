// The studio's service worker. It does one thing: show a notification when the engine wakes the phone,
// and open the studio when the notification is tapped. The engine's message carries no words, so the
// words are these.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('Yapped', {
      body: 'Your session is cut. Open Today to see what is ready.',
      icon: '/icon-192.png',
      tag: 'yapped-ready',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
      for (const client of open) if ('focus' in client) return client.focus();
      return self.clients.openWindow('/');
    }),
  );
});
