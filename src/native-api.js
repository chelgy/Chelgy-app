import { Capacitor } from '@capacitor/core';

// Inside the iOS app, "/api/..." has to point at the real server
if (Capacitor.isNativePlatform()) {
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) =>
    realFetch(typeof input === 'string' && input.startsWith('/api/') ? 'https://chelgy.app' + input : input, init);
}
