import { describe, expect, it } from 'vitest';

import {
  acceptsDevLogin,
  auth0ProbeUrl,
  blockingContainers,
} from './local-verification-preflight';

const devIssuer = 'https://tumi-dev.eu.auth0.com';
const origin = 'http://localhost:4200';

describe('local verification preflight', () => {
  it('uses the exact registered callback without sending a secret', () => {
    const url = auth0ProbeUrl(devIssuer, 'test-client', origin);
    expect(url.origin).toBe(devIssuer);
    expect(url.pathname).toBe('/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe(origin + '/callback');
    expect(url.searchParams.has('client_secret')).toBe(false);
  });

  it('rejects other origins and non-development Auth0 issuers', () => {
    expect(() =>
      auth0ProbeUrl(devIssuer, 'test-client', 'http://localhost:4520'),
    ).toThrow('registered');
    expect(() =>
      auth0ProbeUrl('https://tumi.eu.auth0.com', 'test-client', origin),
    ).toThrow('development');
  });

  it('accepts a login redirect, not callback errors or unrelated redirects', () => {
    function response(status: number, location?: string) {
      return { status, headers: new Headers(location ? { location } : {}) };
    }
    expect(acceptsDevLogin(response(302, '/u/login?state=opaque'))).toBe(true);
    expect(acceptsDevLogin(response(403))).toBe(false);
    expect(
      acceptsDevLogin(response(302, origin + '/callback?error=unauthorized')),
    ).toBe(false);
    expect(
      acceptsDevLogin(response(302, 'https://other.example/u/login')),
    ).toBe(false);
  });

  it('ignores retained Stripe listeners but detects running app and other containers', () => {
    expect(
      blockingContainers(
        'project-stripe-1\tstripe\nproject-app-1\tevorto\nsome-other-job\t\n',
      ),
    ).toEqual(['project-app-1', 'some-other-job']);
  });
});
