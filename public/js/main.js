'use strict';
(async function boot() {
  if (window.WCTheme) WCTheme.sync();
  App.routes['/account'] = App.accountView;
  try {
    const r = await App.api('GET', '/api/me', undefined, { noRedirect: true });
    App.user = r.user;
  } catch (e) {
    App.user = null;
    // Offline with a cached session: let the tablet keep working from the last known user.
    if (e.network) {
      try { App.user = JSON.parse(localStorage.getItem('wirecrew.lastUser')); } catch {}
    }
  }
  if (App.user) try { localStorage.setItem('wirecrew.lastUser', JSON.stringify(App.user)); } catch {}
  App.route(location.pathname, false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
