/* Paint the theme before the first frame. The field app is light-only: engineers
   read it outdoors and the dark theme made the checklist and photo cards hard to
   see, so the phone's preference and any old saved choice are ignored. Kept as a
   file (not inline) so the app can run under a strict CSP with script-src 'self'. */
try {
  localStorage.removeItem('ktmFieldTheme');
} catch (e) {}
document.documentElement.setAttribute('data-theme', 'light');
