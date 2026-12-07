import { describe, expect, it } from '@effect/vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const setupFiles = [
  '.codex/environments/environment.toml',
  '.codex/environments/setup.sh',
  'helpers/setup-worktree.sh',
  't3.json',
];

const readCodexCommand = (cwd: string): string => {
  const config = fs.readFileSync(
    path.join(cwd, '.codex/environments/environment.toml'),
    'utf8',
  );
  const command = /^script = "([^"]+)"$/m.exec(config)?.[1];
  if (!command) throw new Error('Missing Codex setup command');
  return command;
};

const readT3Command = (cwd: string): string => {
  const config: {
    scripts: { command: string; runOnWorktreeCreate: boolean }[];
  } = JSON.parse(fs.readFileSync(path.join(cwd, 't3.json'), 'utf8'));
  const command = config.scripts.find(
    (script) => script.runOnWorktreeCreate,
  )?.command;
  if (!command) throw new Error('Missing T3 Code worktree setup command');
  return command;
};

const testEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      name !== 'CODEX_SOURCE_ROOT' &&
      name !== 'FONT_AWESOME_TOKEN' &&
      !name.startsWith('GIT_'),
  ),
);
const gitEnvironment = {
  ...testEnvironment,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

const runGit = (cwd: string, ...commandArguments: readonly string[]): string =>
  execFileSync(
    'git',
    ['-c', `core.hooksPath=${os.devNull}`, ...commandArguments],
    {
      cwd,
      encoding: 'utf8',
      env: gitEnvironment,
    },
  );

const createFixture = () => {
  const fixtureRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'evorto env setup '),
  );

  try {
    const mainCheckout = path.join(
      fixtureRoot,
      'main checkout\nwith a newline',
    );
    const worktree = path.join(fixtureRoot, 'linked worktree');
    const stubBin = path.join(fixtureRoot, 'stub bin');

    fs.mkdirSync(mainCheckout);
    fs.mkdirSync(stubBin);
    fs.writeFileSync(path.join(mainCheckout, '.gitignore'), '.env*\n');
    fs.writeFileSync(path.join(mainCheckout, 'tracked.txt'), 'fixture\n');

    for (const file of setupFiles) {
      const destination = path.join(mainCheckout, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(repositoryRoot, file), destination);
    }

    runGit(mainCheckout, 'init', '--initial-branch=main');
    runGit(mainCheckout, 'config', 'user.email', 'codex@example.test');
    runGit(mainCheckout, 'config', 'user.name', 'Codex Test');
    runGit(mainCheckout, 'add', '.');
    runGit(mainCheckout, 'commit', '--no-gpg-sign', '-m', 'Create fixture');
    runGit(mainCheckout, 'worktree', 'add', '-b', 'fixture-worktree', worktree);
    runGit(mainCheckout, 'remote', 'add', 'origin', mainCheckout);

    const bunStub = path.join(stubBin, 'bun');
    fs.writeFileSync(
      bunStub,
      '#!/bin/sh\ncase " $* " in\n  *" env:runtime "*|*" runtime-environment.ts "*|*"/runtime-environment.ts "*) exit 97 ;;\n  *" -e "*) PATH="$SETUP_ORIGINAL_PATH" exec bun "$@" ;;\nesac\nprintf "%s\n" "$*"\n',
    );
    fs.chmodSync(bunStub, 0o755);

    return {
      fixtureRoot,
      mainCheckout,
      runSetup: (
        cwd = worktree,
        tool: 'codex' | 't3' = 'codex',
        token = 'fixture-token',
      ) => {
        const environment = {
          ...gitEnvironment,
          ...(token ? { FONT_AWESOME_TOKEN: token } : {}),
          SETUP_ORIGINAL_PATH: process.env['PATH'] ?? '',
          ...(tool === 't3'
            ? {
                T3CODE_PROJECT_ROOT: mainCheckout,
                T3CODE_WORKTREE_PATH: worktree,
              }
            : { CODEX_SOURCE_ROOT: mainCheckout }),
          PATH: `${stubBin}${path.delimiter}${process.env['PATH'] ?? ''}`,
        };

        const command =
          tool === 't3' ? readT3Command(cwd) : readCodexCommand(cwd);
        const result = spawnSync('bash', ['-c', command], {
          cwd,
          encoding: 'utf8',
          env: environment,
        });

        if (result.error) {
          throw result.error;
        }
        if (result.status !== 0) {
          throw new Error(
            `Setup failed with status ${result.status}: ${result.stderr}`,
          );
        }

        return {
          stderr: result.stderr,
          stdout: result.stdout,
        };
      },
      worktree,
    };
  } catch (error) {
    fs.rmSync(fixtureRoot, { force: true, recursive: true });
    throw error;
  }
};

describe('Worktree environment setup', () => {
  it('copies a missing .env from the main checkout into a linked worktree', () => {
    const fixture = createFixture();
    const secret = 'SECRET_VALUE=do-not-log-this\n';

    try {
      fs.writeFileSync(path.join(fixture.mainCheckout, '.env'), secret);

      const output = fixture.runSetup();
      const worktreeEnvironmentPath = path.join(fixture.worktree, '.env');

      expect(fs.readFileSync(worktreeEnvironmentPath, 'utf8')).toBe(secret);
      expect(fs.statSync(worktreeEnvironmentPath).mode & 0o777).toBe(0o600);
      expect(output.stdout).toContain('Copied .env from the main checkout.');
      expect(`${output.stdout}\n${output.stderr}`).not.toContain(secret.trim());
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('preserves an existing worktree .env', () => {
    const fixture = createFixture();
    const worktreeEnvironmentPath = path.join(fixture.worktree, '.env');

    try {
      fs.writeFileSync(
        path.join(fixture.mainCheckout, '.env'),
        'SOURCE=main\n',
      );
      fs.writeFileSync(worktreeEnvironmentPath, 'SOURCE=worktree\n');

      const output = fixture.runSetup();

      expect(fs.readFileSync(worktreeEnvironmentPath, 'utf8')).toBe(
        'SOURCE=worktree\n',
      );
      expect(output.stdout).not.toContain(
        'Copied .env from the main checkout.',
      );
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('succeeds when the main checkout has no .env', () => {
    const fixture = createFixture();

    try {
      expect(() => fixture.runSetup()).not.toThrow();
      expect(fs.existsSync(path.join(fixture.worktree, '.env'))).toBe(false);
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('refreshes a detached Codex worktree without writing a runtime snapshot', () => {
    const fixture = createFixture();
    try {
      runGit(fixture.worktree, 'switch', '--detach');
      runGit(
        fixture.mainCheckout,
        'commit',
        '--allow-empty',
        '--no-gpg-sign',
        '-m',
        'Advance source branch',
      );
      const sourceCommit = runGit(
        fixture.mainCheckout,
        'rev-parse',
        'HEAD',
      ).trim();
      const output = fixture.runSetup();
      expect(runGit(fixture.worktree, 'rev-parse', 'HEAD').trim()).toBe(
        sourceCommit,
      );
      expect(output.stdout).not.toContain(
        'helpers/testing/runtime-environment.ts',
      );
      expect(fs.existsSync(path.join(fixture.worktree, '.env.dev'))).toBe(
        false,
      );
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('installs after Codex refreshes onto a branch without the shared helper', () => {
    const fixture = createFixture();
    try {
      runGit(fixture.worktree, 'switch', '--detach');
      runGit(fixture.mainCheckout, 'rm', 'helpers/setup-worktree.sh');
      runGit(
        fixture.mainCheckout,
        'commit',
        '--no-gpg-sign',
        '-m',
        'Remove helper',
      );
      const output = fixture.runSetup();
      expect(output.stdout).toContain(
        'install --no-env-file --frozen-lockfile',
      );
      expect(
        fs.existsSync(path.join(fixture.worktree, 'helpers/setup-worktree.sh')),
      ).toBe(false);
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('runs the T3 Code action on its selected commit using registry credentials from .env', () => {
    const fixture = createFixture();

    try {
      const selectedCommit = runGit(
        fixture.worktree,
        'rev-parse',
        'HEAD',
      ).trim();
      runGit(fixture.worktree, 'switch', '--detach');
      runGit(
        fixture.mainCheckout,
        'commit',
        '--allow-empty',
        '--no-gpg-sign',
        '-m',
        'Advance main',
      );
      fs.writeFileSync(
        path.join(fixture.mainCheckout, '.env'),
        'FONT_AWESOME_TOKEN=fixture-dotenv-token\n',
      );
      fs.writeFileSync(
        path.join(fixture.worktree, '.env.local'),
        'FONT_AWESOME_TOKEN=\n',
      );

      const output = fixture.runSetup(fixture.worktree, 't3', '');

      expect(runGit(fixture.worktree, 'rev-parse', 'HEAD').trim()).toBe(
        selectedCommit,
      );
      expect(output.stdout).toContain(
        'install --no-env-file --env-file=.env --frozen-lockfile',
      );
      expect(output.stdout).not.toContain(
        'helpers/testing/runtime-environment.ts',
      );
      expect(fs.existsSync(path.join(fixture.worktree, '.env.dev'))).toBe(
        false,
      );
      expect(output.stdout + output.stderr).not.toContain(
        'fixture-dotenv-token',
      );
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('runs setup in an older worktree using the project checkout script', () => {
    const fixture = createFixture();

    try {
      fs.unlinkSync(path.join(fixture.worktree, 'helpers/setup-worktree.sh'));
      fs.writeFileSync(
        path.join(fixture.mainCheckout, '.env'),
        'SOURCE=main\n',
      );

      fixture.runSetup(fixture.worktree, 't3');

      expect(fs.readFileSync(path.join(fixture.worktree, '.env'), 'utf8')).toBe(
        'SOURCE=main\n',
      );
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);

  it('does not copy over the main checkout .env when setup runs there', () => {
    const fixture = createFixture();
    const mainEnvironmentPath = path.join(fixture.mainCheckout, '.env');

    try {
      fs.writeFileSync(mainEnvironmentPath, 'SOURCE=main\n');

      expect(() => fixture.runSetup(fixture.mainCheckout)).not.toThrow();
      expect(fs.readFileSync(mainEnvironmentPath, 'utf8')).toBe(
        'SOURCE=main\n',
      );
    } finally {
      fs.rmSync(fixture.fixtureRoot, { force: true, recursive: true });
    }
  }, 15_000);
});
