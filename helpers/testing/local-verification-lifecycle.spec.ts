import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const helpers = 'helpers/testing';
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForFile(file: string) {
  const deadline = Date.now() + 4000;
  while (!fs.existsSync(file)) {
    if (Date.now() >= deadline)
      throw new Error('Fixture did not start: ' + file);
    await sleep(20);
  }
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evorto-verification-'));
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  const env = {
    ...process.env,
    PATH: root + path.delimiter + (process.env['PATH'] ?? ''),
    FIXTURE: root,
    POSTGRES_USER: 'fixture',
    POSTGRES_PASSWORD: 'fixture-password',
    POSTGRES_HOST_PORT: '5439',
    POSTGRES_INTEGRATION_DATABASE_URL: 'unrelated-inherited-url',
  };
  return { root, cleanup, env };
}

describe('local verification lifecycle', () => {
  it('keeps the slot locked until the cancelled command finishes cleanup', async () => {
    const { root, cleanup } = fixture();
    const env = { ...process.env, EVORTO_LOCK_FIXTURE: root };
    const lock = [
      helpers + '/with-verification-lock.sh',
      path.join(root, 'slot'),
    ];
    const contender = () => spawnSync('bash', [...lock, 'true']);
    const child = spawn(
      'bash',
      [
        ...lock,
        'bun',
        helpers + '/run-with-wall-clock-timeout.ts',
        '0',
        '8',
        'bash',
        '-c',
        `trap 'touch "$EVORTO_LOCK_FIXTURE/cleaning"
        until [[ -e "$EVORTO_LOCK_FIXTURE/release" ]]; do sleep .04; done
        exit 143' TERM
        touch "$EVORTO_LOCK_FIXTURE/ready"
        while :; do sleep .04; done`,
      ],
      { env, stdio: 'ignore' },
    );
    const exit = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    try {
      await waitForFile(path.join(root, 'ready'));
      expect(contender().status).toBe(75);
      child.kill('SIGTERM');
      await waitForFile(path.join(root, 'cleaning'));
      expect(contender().status).toBe(75);
      fs.writeFileSync(path.join(root, 'release'), '');
      expect(await exit).toBe(143);
      expect(contender().status).toBe(0);
    } finally {
      if (child.exitCode === null) {
        fs.writeFileSync(path.join(root, 'release'), '');
        child.kill('SIGTERM');
        await exit;
      }
      cleanup();
    }
  }, 12_000);

  it.each([
    ['success', 0, true],
    ['test failure', 37, true],
    ['binding mismatch', 1, false],
    ['cluster mismatch', 21, false],
    ['readiness timeout', 1, false],
    ['leftover container', 1, true],
    ['cancel during cleanup', 0, true],
  ])(
    'stops only its disposable container after %s',
    async (mode, code, runs) => {
      const { root, cleanup, env } = fixture();
      try {
        fs.writeFileSync(
          path.join(root, 'docker'),
          `#!/bin/bash
case "$1" in
  compose) echo postgres:17 ;;
  run) echo owned-container > "$5" ;;
  port)
    if [[ "$MODE" == 'binding mismatch' ]]; then echo 0.0.0.0:55331; else echo 127.0.0.1:55331; fi ;;
  exec)
    if [[ "$3" == psql ]]; then echo 234567; else [[ "$MODE" != 'readiness timeout' ]]; fi ;;
  stop)
    if [[ "$MODE" == 'cancel during cleanup' ]]; then
      touch "$FIXTURE/stopping"
      until [[ -e "$FIXTURE/release" ]]; do /bin/sleep .04; done
    fi
    echo "$*" > "$FIXTURE/stopped" ;;
  ps)
    printf '%s\n' "$*" > "$FIXTURE/verified"
    if [[ "$MODE" == 'leftover container' || ! -e "$FIXTURE/stopped" ]]; then echo owned-container; fi ;;
  *) exit 98 ;;
esac
`,
          { mode: 0o700 },
        );
        fs.writeFileSync(path.join(root, 'sleep'), '#!/bin/sh\nexit 0\n', {
          mode: 0o700,
        });
        fs.writeFileSync(
          path.join(root, 'bun'),
          `#!/bin/bash
case "$1" in
  -e) printf 'postgresql://fixture:fixture-password@127.0.0.1:%s/evorto_postgres_integration' "$POSTGRES_HOST_PORT" ;;
  --no-env-file) [[ "$MODE" != 'cluster mismatch' ]] || exit 21 ;;
  */run-postgres-integration.ts)
    printf '%s\n' "$POSTGRES_INTEGRATION_DATABASE_URL" > "$FIXTURE/runner"
    [[ "$MODE" != 'test failure' ]] || exit 37 ;;
  *) exit 99 ;;
esac
`,
          { mode: 0o700 },
        );
        const args = [helpers + '/with-disposable-integration-postgres.sh'];
        if (mode === 'cancel during cleanup') {
          const child = spawn('bash', args, {
            detached: true,
            env: { ...env, MODE: mode },
            stdio: 'ignore',
          });
          const exit = new Promise<number | null>((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
          });
          try {
            await waitForFile(path.join(root, 'stopping'));
            if (!child.pid) throw new Error('Missing fixture process ID');
            process.kill(-child.pid, 'SIGTERM');
            fs.writeFileSync(path.join(root, 'release'), '');
            expect(await exit).toBe(code);
          } finally {
            fs.writeFileSync(path.join(root, 'release'), '');
            await exit;
          }
        } else {
          const result = spawnSync('bash', args, {
            env: { ...env, MODE: mode },
            encoding: 'utf8',
            timeout: 5000,
          });
          expect(result.status, result.stderr).toBe(code);
          if (mode === 'leftover container')
            expect(result.stderr).toContain('Could not verify removal');
        }
        expect(
          fs.readFileSync(path.join(root, 'verified'), 'utf8').trim(),
        ).toBe('ps -aq --filter id=owned-container');
        expect(fs.readFileSync(path.join(root, 'stopped'), 'utf8').trim()).toBe(
          'stop --time 5 owned-container',
        );
        expect(fs.existsSync(path.join(root, 'runner'))).toBe(runs);
        if (runs)
          expect(fs.readFileSync(path.join(root, 'runner'), 'utf8')).toContain(
            '@127.0.0.1:55331/evorto_postgres_integration',
          );
      } finally {
        cleanup();
      }
    },
  );

  it('refuses retained Compose volumes without arming teardown', () => {
    const { root, cleanup, env } = fixture();
    try {
      fs.writeFileSync(
        path.join(root, 'bun'),
        '#!/bin/bash\nshift 3\nexec "$@"\n',
        { mode: 0o700 },
      );
      fs.writeFileSync(
        path.join(root, 'docker'),
        `#!/bin/bash
printf '%s\n' "$*" >> "$FIXTURE/log"
[[ "$1" != volume ]] || echo retained-postgres-volume
`,
        { mode: 0o700 },
      );
      const result = spawnSync('bash', [helpers + '/docker-webserver.sh'], {
        env: {
          ...env,
          COMPOSE_PROJECT_NAME: 'evorto-verify-fixture',
          EVORTO_SLOT_VERIFICATION: '1',
        },
        encoding: 'utf8',
        timeout: 4000,
      });
      expect(result.status, result.stderr).toBe(3);
      expect(result.stderr).toContain(
        'verification Compose project is not empty',
      );
      expect(fs.readFileSync(path.join(root, 'log'), 'utf8')).not.toMatch(
        /compose (?:up|down|build)\b/u,
      );
    } finally {
      cleanup();
    }
  });
});
