const CACHE_NAME = 'aeromeda-tms-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Handle real Web Push payloads (when connected to VAPID / FCM)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Aeromeda TMS',
    body: 'You have a task update.',
    task_id: null,
  };
  try {
    if (event.data) {
      payload = { ...payload, ...event.data.json() };
    }
  } catch {
    if (event.data) payload.body = event.data.text();
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body || payload.message,
      icon: '/assets/aeromeda-favicon.png',
      badge: '/assets/aeromeda-favicon.png',
      tag: payload.task_id ? `tms-task-${payload.task_id}` : `tms-notif-${Date.now()}`,
      renotify: true,
      data: { task_id: payload.task_id || null },
    })
  );
});

// Clicking a notification focuses the app and opens the relevant task
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const taskId = event.notification.data && event.notification.data.task_id;
  const targetUrl = taskId ? `/app/?task=${taskId}` : '/app/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.includes('/app/') && 'focus' in client) {
          client.focus();
          if (taskId) {
            client.postMessage({ type: 'OPEN_TASK', task_id: taskId });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
