import { ConfigProvider, Effect } from 'effect';
import fs from 'node:fs';
import path from 'node:path';

export interface RuntimeConfigProviderOptions {
  cwd?: string;
}

const EMPTY_PROVIDER = ConfigProvider.fromUnknown({});

const resolveDotEnvironmentFiles = (
  _options: RuntimeConfigProviderOptions = {},
) => ['.env.dev.local', '.env.dev', '.env'];

const loadDotEnvironmentProvider = (filePath: string) =>
  Effect.try({
    catch: (error) =>
      new Error(`Failed to load config file ${filePath}: ${String(error)}`),
    try: () => {
      if (!fs.existsSync(filePath)) {
        return EMPTY_PROVIDER;
      }

      return ConfigProvider.fromDotEnvContents(
        fs.readFileSync(filePath, 'utf8'),
        { preserveEmptyStrings: true },
      );
    },
  });

export const resolveRuntimeConfigFilePaths = (
  options: RuntimeConfigProviderOptions = {},
) => {
  const cwd = options.cwd ?? process.cwd();
  return resolveDotEnvironmentFiles(options).map((file) =>
    path.resolve(cwd, file),
  );
};

export const makeRuntimeConfigProvider = (
  options: RuntimeConfigProviderOptions = {},
) =>
  Effect.gen(function* () {
    // Vite's client BASE_URL is a path. Server configuration needs the origin
    // that env:run provides through the process environment.
    let provider = ConfigProvider.fromEnv({
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      preserveEmptyStrings: true,
    });

    for (const filePath of resolveRuntimeConfigFilePaths(options)) {
      const dotEnvironmentProvider =
        yield* loadDotEnvironmentProvider(filePath);
      provider = ConfigProvider.orElse(provider, dotEnvironmentProvider);
    }

    return provider;
  });
