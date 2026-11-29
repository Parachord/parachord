/**
 * A failed fetch says why. Node's fetch rejects every network failure with
 * the same "fetch failed" and puts the reason in `error.cause`; proxy-fetch
 * and public-fetch passed on only the message, so a scrobble queued after
 * ListenBrainz's server dropped the TLS handshake read "fetch failed" and the
 * cause took an afternoon to find (2026-11-29). fetchErrorText adds the
 * cause's code and message.
 */
const { fetchErrorText } = require('../../main-process/public-fetch');
const { registerProxyFetchIpc } = require('../../main-process/ipc/proxy-fetch');

const failed = (cause) => Object.assign(new TypeError('fetch failed'), { cause });
const withCode = (code, message) => Object.assign(new Error(message), { code });

describe('fetchErrorText', () => {
  test('adds the cause\'s code and message', () => {
    expect(fetchErrorText(failed(withCode('ECONNRESET', 'Client network socket disconnected before secure TLS connection was established'))))
      .toBe('fetch failed (ECONNRESET: Client network socket disconnected before secure TLS connection was established)');
  });
  test('a timeout, a lookup failure, a cause with no code', () => {
    expect(fetchErrorText(failed(withCode('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')))).toBe('fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)');
    expect(fetchErrorText(failed(withCode('ENOTFOUND', 'getaddrinfo ENOTFOUND api.listenbrainz.org')))).toBe('fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND api.listenbrainz.org)');
    expect(fetchErrorText(failed(new Error('other side closed')))).toBe('fetch failed (other side closed)');
  });
  test('several addresses tried (an AggregateError): the first one\'s reason', () => {
    const agg = Object.assign(new AggregateError([withCode('ECONNREFUSED', 'connect ECONNREFUSED 1.2.3.4:443'), withCode('ENETUNREACH', 'x')], ''), { code: 'ECONNREFUSED' });
    expect(fetchErrorText(failed(agg))).toBe('fetch failed (ECONNREFUSED: connect ECONNREFUSED 1.2.3.4:443)');
  });
  test('no cause: the message as before; nothing: a plain fallback; a long reason is cut', () => {
    expect(fetchErrorText(new Error('Too many redirects'))).toBe('Too many redirects');
    expect(fetchErrorText(null)).toBe('Fetch failed');
    expect(fetchErrorText(failed(new Error('x'.repeat(400)))).length).toBeLessThanOrEqual(220);
  });
});

test('proxy-fetch returns and logs the reason', async () => {
  const logged = [];
  const handlers = new Map();
  registerProxyFetchIpc({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    fetchImpl: async () => { throw failed(withCode('ECONNRESET', 'Client network socket disconnected before secure TLS connection was established')); },
    log: (...args) => logged.push(args.join(' ')),
  });
  const result = await handlers.get('proxy-fetch')(null, 'https://api.listenbrainz.org/1/submit-listens', { method: 'POST', body: '{}' });
  expect(result).toEqual({ success: false, error: 'fetch failed (ECONNRESET: Client network socket disconnected before secure TLS connection was established)' });
  expect(logged.some((l) => l.includes('ECONNRESET'))).toBe(true);
});
