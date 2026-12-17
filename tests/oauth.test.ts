import { describe, expect, it } from 'vitest';
import { createPkceChallenge, readGithubOAuthConfig } from '../apps/api/src/oauth.js';
import { sanitizeReturnPath } from '../packages/contracts/src/create.js';
import { discoverFilterQuery, escapeLikePattern } from '../packages/contracts/src/discovery.js';
import { gameCardSchema } from '../packages/contracts/src/play.js';

describe('discovery search & game card contracts', () => {
  it('escapes SQL LIKE wildcard characters safely', () => {
    expect(escapeLikePattern('100%_test\\game')).toBe('100\\%\\_test\\\\game');
  });

  it('validates and trims discovery filter parameters', () => {
    expect(discoverFilterQuery.parse({ q: '  星星  ', tag: ' 益智 ' })).toEqual({ q: '星星', tag: '益智' });
    expect(discoverFilterQuery.parse({ q: '   ', tag: '' })).toEqual({ q: undefined, tag: undefined });
    expect(discoverFilterQuery.safeParse({ q: 'a'.repeat(61) }).success).toBe(false);
    expect(discoverFilterQuery.safeParse({ q: 'bad\0text' }).success).toBe(false);
    expect(discoverFilterQuery.safeParse({ tag: 't'.repeat(33) }).success).toBe(false);
  });

  it('validates playCount, likeCount and optional remixedFrom on GameCard', () => {
    const base = {
      id: '10000000-0000-4000-8000-000000000001',
      versionId: '20000000-0000-4000-8000-000000000001',
      slug: 'star-remix',
      title: '星星二创',
      description: '二创作品',
      tags: ['街机'],
      author: '测试作者',
      publishedAt: '2026-12-18T00:00:00.000Z',
      themeColor: '#1d4ed8',
      coverUrl: 'http://127.0.0.1:8081/games/10000000-0000-4000-8000-000000000001/versions/20000000-0000-4000-8000-000000000001/cover.svg',
      playCount: 5,
      likeCount: 2,
      remixedFrom: { slug: 'star-catcher', title: '星星接力', author: '样例作者' },
    };
    expect(gameCardSchema.parse(base)).toEqual(base);
    expect(gameCardSchema.safeParse({ ...base, playCount: -1 }).success).toBe(false);
    expect(gameCardSchema.safeParse({ ...base, likeCount: 1.5 }).success).toBe(false);
  });
});

describe('OAuth helpers & security boundaries', () => {
  it('sanitizes return paths against open redirects', () => {
    expect(sanitizeReturnPath('/discover')).toBe('/discover');
    expect(sanitizeReturnPath('/studio/remix/star-catcher')).toBe('/studio/remix/star-catcher');
    expect(sanitizeReturnPath('/me/account')).toBe('/me/account');
    expect(sanitizeReturnPath('/studio/drafts/10000000-0000-4000-8000-000000000001?job=abc')).toBe(
      '/studio/drafts/10000000-0000-4000-8000-000000000001?job=abc',
    );
    expect(sanitizeReturnPath('//evil.test/steal')).toBe('/studio');
    expect(sanitizeReturnPath('https://evil.test/steal')).toBe('/studio');
    expect(sanitizeReturnPath('/\\evil.test')).toBe('/studio');
    expect(sanitizeReturnPath('/login')).toBe('/studio');
  });

  it('computes RFC 7636 PKCE S256 challenges accurately', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(createPkceChallenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('disables GitHub OAuth when credentials are absent and rejects invalid endpoint overrides', () => {
    expect(readGithubOAuthConfig({})).toBeNull();
    expect(readGithubOAuthConfig({ GITHUB_CLIENT_ID: 'only-id' })).toBeNull();
    expect(readGithubOAuthConfig({
      GITHUB_CLIENT_ID: 'cid',
      GITHUB_CLIENT_SECRET: 'csec',
    })).toEqual({
      clientId: 'cid',
      clientSecret: 'csec',
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      apiBaseUrl: 'https://api.github.com',
    });
    expect(() => readGithubOAuthConfig({
      GITHUB_CLIENT_ID: 'cid',
      GITHUB_CLIENT_SECRET: 'csec',
      GITHUB_API_BASE_URL: 'https://user:pass@api.github.com',
    })).toThrow();
    expect(() => readGithubOAuthConfig({
      GITHUB_CLIENT_ID: 'cid',
      GITHUB_CLIENT_SECRET: 'csec',
      GITHUB_API_BASE_URL: 'https://api.example',
    })).toThrow();
  });
});
