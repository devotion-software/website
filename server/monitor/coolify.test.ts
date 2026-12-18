import { describe, expect, test } from 'bun:test';
import { DEPLOY_GRACE_MS, deployExplainsFailure, parseCoolifyTime } from './coolify.ts';

const now = Date.parse('2026-12-18T12:00:00Z');
const at = (msAgo: number) => new Date(now - msAgo).toISOString();

describe('parseCoolifyTime', () => {
  test('ISO with a zone', () => {
    expect(parseCoolifyTime('2026-12-18T11:43:00.000000Z')).toBe(Date.parse('2026-12-18T11:43:00Z'));
  });
  test('no zone is UTC, not local time', () => {
    expect(parseCoolifyTime('2026-12-18 11:43:00')).toBe(Date.parse('2026-12-18T11:43:00Z'));
  });
  test('missing or junk', () => {
    expect(parseCoolifyTime(null)).toBeNull();
    expect(parseCoolifyTime('soon')).toBeNull();
  });
});

describe('deployExplainsFailure', () => {
  test('a queued or running deploy explains it', () => {
    expect(deployExplainsFailure({ status: 'in_progress', createdAt: at(60 * 60_000), updatedAt: at(60_000) }, now)).toBe(true);
    expect(deployExplainsFailure({ status: 'queued', createdAt: at(1000), updatedAt: at(1000) }, now)).toBe(true);
  });

  test('a deploy that just ended explains it, finished or failed', () => {
    expect(deployExplainsFailure({ status: 'finished', createdAt: at(4 * 60_000), updatedAt: at(60_000) }, now)).toBe(true);
    expect(deployExplainsFailure({ status: 'failed', createdAt: at(4 * 60_000), updatedAt: at(2 * 60_000) }, now)).toBe(true);
  });

  test('one that ended a while ago does not', () => {
    expect(deployExplainsFailure({ status: 'finished', createdAt: at(30 * 60_000), updatedAt: at(DEPLOY_GRACE_MS + 1000) }, now)).toBe(false);
  });

  test('no deploys, or no usable time', () => {
    expect(deployExplainsFailure(null, now)).toBe(false);
    expect(deployExplainsFailure({ status: 'finished', createdAt: '', updatedAt: '' }, now)).toBe(false);
  });

  test('a timestamp far in the future (clock skew or a bad value) does not', () => {
    expect(deployExplainsFailure({ status: 'finished', createdAt: at(-60 * 60_000), updatedAt: at(-60 * 60_000) }, now)).toBe(false);
  });
});
