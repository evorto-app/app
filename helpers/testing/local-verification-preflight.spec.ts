import { describe, expect, it } from 'vitest';

import {
  acceptsDevLogin,
  auth0ProbeUrl,
  blockingContainers,
  disposableIntegrationUrl,
  localDockerHost,
} from './local-verification-preflight';

const devIssuer = 'https://tumi-dev.eu.auth0.com';
const origin = 'http://localhost:4200';

describe('local verification preflight', () => {
  it('pins the selected local socket without falling back from a remote context', () => {
    const socket = '/tmp/evorto-docker.sock';
    const local = 'unix://' + socket;
    const inspect = (name: string) => {
      if (name === 'remote') return 'ssh://other-machine';
      return local;
    };
    const isSocket = (path: string) => path === socket;
    expect(localDockerHost({}, inspect, isSocket)).toBe(local);
    expect(localDockerHost({ DOCKER_HOST: local }, inspect, isSocket)).toBe(
      local,
    );
    expect(() =>
      localDockerHost(
        { DOCKER_CONTEXT: 'remote', DOCKER_HOST: local },
        inspect,
        isSocket,
      ),
    ).toThrow('local Docker Unix socket');
    expect(() =>
      localDockerHost(
        { DOCKER_HOST: 'tcp://localhost:2375' },
        inspect,
        isSocket,
      ),
    ).toThrow('local Docker Unix socket');
    expect(() =>
      localDockerHost(
        { DOCKER_HOST: 'unix:///not-a-socket' },
        inspect,
        isSocket,
      ),
    ).toThrow('local Docker Unix socket');
  });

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

  it('accepts equivalent dev issuers without permitting other paths', () => {
    expect(
      auth0ProbeUrl(devIssuer + ':443/', 'test-client', origin).origin,
    ).toBe(devIssuer);
    expect(() =>
      auth0ProbeUrl(devIssuer + '/other', 'test-client', origin),
    ).toThrow('development');
  });

  it('points to the disposable container IPv4 port with encoded credentials', () => {
    const url = new URL(
      disposableIntegrationUrl('55331', 'user@local', 'colon:pass'),
    );
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe('55331');
    expect(url.username).toBe('user%40local');
    expect(url.password).toBe('colon%3Apass');
    expect(url.pathname).toBe('/evorto_postgres_integration');
    expect(url.searchParams.get('sslmode')).toBe('disable');
  });

  it('exempts only a verified orphaned listener in a different project', () => {
    const row = {
      id: 'verified',
      name: 'other-stripe-1',
      project: 'other',
      worktree: '/evorto/worktree',
      service: 'stripe',
      ports: '',
      command: '"/bin/sh /usr/local/bin/stripe-listen-docker"',
    };
    const verify = (id: string) => id === 'verified';
    const worktrees = new Set(['/evorto/worktree']);
    expect(blockingContainers([row], 'selected', worktrees, verify)).toEqual(
      [],
    );
    expect(blockingContainers([row], 'other', worktrees, verify)).toEqual([
      row.name,
    ]);
    expect(
      blockingContainers(
        [{ ...row, id: 'unknown' }],
        'selected',
        worktrees,
        verify,
      ),
    ).toEqual([row.name]);
    expect(
      blockingContainers(
        [{ ...row, ports: '0.0.0.0:1212->1212/tcp' }],
        'selected',
        worktrees,
        verify,
      ),
    ).toEqual([row.name]);
    const unrelated = {
      ...row,
      id: 'outside',
      name: 'wild-agent-searxng-1',
      project: 'wild-agent',
      worktree: '/wild-agent',
      service: 'searxng',
      ports: '127.0.0.1:8088->8080/tcp',
    };
    expect(
      blockingContainers([unrelated], 'selected', worktrees, verify),
    ).toEqual([]);
    expect(
      blockingContainers(
        [{ ...unrelated, project: 'evorto-verify-another-run' }],
        'selected',
        worktrees,
        verify,
      ),
    ).toEqual([unrelated.name]);
    const peer = {
      ...row,
      id: 'app',
      name: 'other-evorto-1',
      service: 'evorto',
    };
    expect(
      blockingContainers([row, peer], 'selected', worktrees, verify),
    ).toEqual([row.name, peer.name]);
  });
});
