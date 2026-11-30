/* Paint the saved theme before the first frame so a dark-theme phone never
   flashes white on open. Kept as a file (not inline) so the app can run under a
   strict CSP with script-src 'self'. */
try {
  var t = localStorage.getItem('ktmFieldTheme') || 'system';
  if (t === 'system') t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t === 'dark' ? 'dark' : 'light');
} catch (e) {}
