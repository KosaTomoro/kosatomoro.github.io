// Loaded only by tests/admin-package.mjs, with --import in NODE_OPTIONS, into the installed copy of kosa-admin it runs.
// It sends every request for another host to the stand-ins' server (KOSA_TEST_ROUTE), naming the real host in a header,
// so the packed command line runs exactly as installed while nothing leaves this machine. Loopback requests (the
// sign-in callback) go where they were going.
const target = process.env.KOSA_TEST_ROUTE;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(target ?? '')) throw new Error('KOSA_TEST_ROUTE is not a loopback address');
const original = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return original(input, init);
  const headers = new Headers(init.headers);
  headers.set('x-kosa-test-host', url.host);
  return original(target + url.pathname + url.search, { ...init, headers });
};
