import { afterAll, describe, expect, test } from 'bun:test';
import { checkVersion, readVersion, tokenFor } from './version.ts';

describe('readVersion', () => {
  test('a string or number version field', () => {
    expect(readVersion({ version: '1.4.0', notes: 'x' })).toBe('1.4.0');
    expect(readVersion({ version: ' v2.0.1 ' })).toBe('v2.0.1');
    expect(readVersion({ version: 3 })).toBe('3');
  });
  test('missing or unusable', () => {
    expect(readVersion({ app: 'x' })).toBeNull();
    expect(readVersion({ version: '' })).toBeNull();
    expect(readVersion({ version: { major: 1 } })).toBeNull();
    expect(readVersion(['1.0.0'])).toBeNull();
    expect(readVersion(null)).toBeNull();
  });
});

test('tokenFor only sends the token to the health URL’s own site', () => {
  expect(tokenFor('https://a.com/version.json', 'https://a.com/health', 'tok')).toBe('tok');
  expect(tokenFor('https://github.com/x/releases/latest.json', 'https://a.com/health', 'tok')).toBeNull();
  expect(tokenFor('https://a.com/v', null, 'tok')).toBeNull();
  expect(tokenFor('https://a.com/v', 'https://a.com/health', null)).toBeNull();
});

describe('checkVersion', () => {
  let answer: () => Response = () => Response.json({ version: '1.0.0' });
  let auth: string | null = null;
  const server = Bun.serve({
    port: 0,
    fetch: (req) => {
      auth = req.headers.get('authorization');
      return answer();
    }
  });
  const url = `http://localhost:${server.port}/latest.json`;
  afterAll(() => server.stop());

  test('first read: no change recorded', async () => {
    const r = await checkVersion(url, 'tok', null);
    expect(r).toMatchObject({ version: '1.0.0', previous: null, changedAt: null });
    expect(r.error).toBeUndefined();
    expect(auth).toBe('Bearer tok');
  });

  test('a new version records the change, and it is kept afterwards', async () => {
    const first = await checkVersion(url, null, null);
    answer = () => Response.json({ version: '1.1.0' });
    const changed = await checkVersion(url, null, first);
    expect(changed).toMatchObject({ version: '1.1.0', previous: '1.0.0' });
    expect(changed.changedAt).toBe(changed.checkedAt);
    const again = await checkVersion(url, null, changed);
    expect(again).toMatchObject({ version: '1.1.0', previous: '1.0.0', changedAt: changed.changedAt });
  });

  test('a failed read keeps the last version and says why', async () => {
    const good = await checkVersion(url, null, null);
    answer = () => new Response('oops', { status: 500 });
    expect(await checkVersion(url, null, good)).toMatchObject({ version: good.version, error: 'HTTP 500' });
    answer = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });
    expect((await checkVersion(url, null, good)).error).toBe("The answer isn't JSON");
    answer = () => Response.json({ name: 'x' });
    expect((await checkVersion(url, null, good)).error).toBe('The JSON has no "version" field');
  });

  test('a report for a different URL is not reused', async () => {
    answer = () => Response.json({ version: '9.9.9' });
    const r = await checkVersion(url, null, { checkedAt: '', url: 'https://other/v', version: '1.0.0', previous: null, changedAt: null });
    expect(r).toMatchObject({ version: '9.9.9', previous: null, changedAt: null });
  });
});
