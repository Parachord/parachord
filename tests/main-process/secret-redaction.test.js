/**
 * main-process/secret-redaction.js: credentials never reach a log line
 * (#1737). A port of mobile's SecretRedaction (shared/.../api/
 * SecretRedaction.kt, parachord-mobile#910) with its test vectors, so the two
 * apps hide the same things.
 */
const { redactSecrets, isSecretHeader, SECRET_QUERY_PARAMS, SECRET_JSON_FIELDS, SECRET_HEADERS } = require('../../main-process/secret-redaction');

describe('redactSecrets (mobile SecretRedactionTest vectors)', () => {
  test('query credentials are redacted', () => {
    expect(redactSecrets('GET https://x.test/rest/stream?u=me&t=abc123&s=salt9&id=7'))
      .toBe('GET https://x.test/rest/stream?u=me&t=REDACTED&s=REDACTED&id=7');
    expect(redactSecrets('https://ws.audioscrobbler.com/2.0/?method=x&api_key=0123abcd&format=json'))
      .toBe('https://ws.audioscrobbler.com/2.0/?method=x&api_key=REDACTED&format=json');
    expect(redactSecrets('--> GET https://g.test/m?key=AIzaSyA1234567890abcdefghijk http/1.1'))
      .toBe('--> GET https://g.test/m?key=REDACTED http/1.1');
    expect(redactSecrets('?apikey=a&access_token=b&token=c')).toBe('?apikey=REDACTED&access_token=REDACTED&token=REDACTED');
    // Parameters that only end in a secret name are kept.
    expect(redactSecrets('?artist=Cher&format=json')).toBe('?artist=Cher&format=json');
  });

  test("Subsonic's password is redacted, a name that only starts with p is kept", () => {
    expect(redactSecrets('GET https://x.test/rest/ping.view?u=alice&p=enc:736b72&v=1.16.1'))
      .toBe('GET https://x.test/rest/ping.view?u=alice&p=REDACTED&v=1.16.1');
    expect(redactSecrets('?page=2&playlist=x')).toBe('?page=2&playlist=x');
  });

  test('a Plex sign-in in a link or a JSON answer is redacted', () => {
    const out = redactSecrets('GET https://192-168-1-2.abc.plex.direct:32400/library/sections?X-Plex-Token=plexSecret123&type=10');
    expect(out).not.toContain('plexSecret123');
    expect(out).toContain('X-Plex-Token=REDACTED&type=10');
    expect(redactSecrets('?x-plex-token=abc12345')).not.toContain('abc12345');
    expect(redactSecrets('{"authToken":"plexSecret123"}')).not.toContain('plexSecret123');
    expect(isSecretHeader('x-plex-token')).toBe(true);
  });

  test('secret headers match case-insensitively', () => {
    for (const h of ['authorization', 'X-Api-Key', 'X-GOOG-API-KEY', 'Api-Key', 'music-user-token']) expect(isSecretHeader(h)).toBe(true);
    expect(isSecretHeader('Content-Type')).toBe(false);
  });

  test("an OAuth redirect's code and state are redacted", () => {
    expect(redactSecrets('parachord://auth/callback/spotify?code=AQBsecretcode&state=xyz123'))
      .toBe('parachord://auth/callback/spotify?code=REDACTED&state=REDACTED');
  });

  test('token fields in a JSON body are redacted', () => {
    const out = redactSecrets('{"access_token":"BQDabc","token_type":"Bearer","refresh_token": "AQDdef","expires_in":3600,"session":{"name":"jh","key":"lfmkey"}}');
    expect(out).not.toContain('BQDabc');
    expect(out).not.toContain('AQDdef');
    expect(out).not.toContain('lfmkey');
    expect(out).toContain('"token_type":"Bearer"');
    expect(out).toContain('"name":"jh"');
    expect(out).toContain('"expires_in":3600');
  });

  test('a playlist link keeps everything but its credentials', () => {
    expect(redactSecrets('https://example.test/list.xspf?id=42&token=abc')).toBe('https://example.test/list.xspf?id=42&token=REDACTED');
  });
});

describe('desktop cases (#1737)', () => {
  test("Last.fm's and Libre.fm's sign-in links and auth.getSession", () => {
    const out = redactSecrets('Requested URL: https://www.last.fm/api/auth/?api_key=abcd1234&token=tok5678');
    expect(out).toBe('Requested URL: https://www.last.fm/api/auth/?api_key=REDACTED&token=REDACTED');
    expect(redactSecrets('https://ws.audioscrobbler.com/2.0/?method=auth.getSession&api_key=k1&token=t1&api_sig=s1&format=json'))
      .not.toMatch(/k1|t1\b/);
  });

  test("Plex's sign-in page carries its PIN code after a #", () => {
    const out = redactSecrets('https://app.plex.tv/auth#?clientID=parachord-x&code=PIN123&context%5Bdevice%5D%5Bproduct%5D=Parachord');
    expect(out).not.toContain('PIN123');
    expect(out).toContain('clientID=parachord-x');
  });

  test('Bearer tokens and key literals in free text', () => {
    expect(redactSecrets('Authorization: Bearer abc.def-ghi')).toBe('Authorization: Bearer REDACTED');
    expect(redactSecrets('key sk-ant-abcdefgh12345 and sk-proj1234567890')).not.toMatch(/abcdefgh12345|proj1234567890/);
  });

  test('anything that is not a string comes back as it was', () => {
    expect(redactSecrets(undefined)).toBeUndefined();
    expect(redactSecrets(42)).toBe(42);
    expect(redactSecrets('')).toBe('');
  });

  test("the lists match mobile's", () => {
    expect(SECRET_QUERY_PARAMS).toEqual(['key', 'api_key', 'apikey', 'access_token', 'refresh_token', 'token', 't', 's', 'sk', 'code', 'state', 'client_secret', 'code_verifier', 'X-Plex-Token', 'p']);
    expect(SECRET_JSON_FIELDS).toEqual(['access_token', 'refresh_token', 'id_token', 'token', 'key', 'api_key', 'session_key', 'client_secret', 'code', 'authToken', 'accessToken']);
    expect(SECRET_HEADERS).toEqual(['Authorization', 'x-api-key', 'x-goog-api-key', 'api-key', 'Music-User-Token', 'X-Plex-Token']);
  });
});

describe('main.js logs URLs through it', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../main.js'), 'utf8');
  test.each([
    "console.log('[Protocol] Sending pending URL:', redactSecrets(global.pendingProtocolUrl));",
    "console.log('[Protocol HTTP] Received:', redactSecrets(url));",
    "redactSecrets(message.url)",
    "console.log('[Protocol] Received URL:', redactSecrets(url));",
    "console.log('[Protocol] Found URL in argv:', redactSecrets(protocolUrlArg));",
    "console.log('Opening SoundCloud auth URL:', redactSecrets(authUrl));",
    "console.log('Requested URL:', redactSecrets(url));",
    "console.log('  URL:', redactSecrets(url));",
    "console.error('❌ Failed to open URL:', redactSecrets(",
  ])('%s', (line) => {
    expect(src).toContain(line);
  });
});

// Settings › About's "Copy Diagnostic Log" is the renderer's log as pasted
// into bug reports: redacted as it's copied, and in the in-app view.
test('the renderer\'s diagnostic log is redacted when it is copied or shown', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const head = app.slice(0, app.indexOf("window.getDiagnosticLog = ") + 200);
  expect(head).toContain("const { redactSecrets } = require('../../main-process/secret-redaction');");
  expect(head).toContain("const text = redactSecrets(header + lines.join('\\n'));");
  expect(head).toMatch(/window\.getDiagnosticLog = \(\) => buffer\.map\(e => \(\{ \.\.\.e, args: e\.args\.map\(a => \(typeof a === 'string' \? redactSecrets\(a\) : a\)\) \}\)\);/);
});
