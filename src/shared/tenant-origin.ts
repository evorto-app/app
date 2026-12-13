const loopbackHostnames = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);
export const isLoopbackHostname = (hostname: string): boolean =>
  loopbackHostnames.has(hostname.toLowerCase());
const tenantDomainValidationMessage =
  'Enter the main website address only, for example section.example.org.';

export class TenantDomainValidationError extends Error {
  readonly _tag = 'TenantDomainValidationError';

  constructor(message = tenantDomainValidationMessage) {
    super(message);
    this.name = 'TenantDomainValidationError';
  }
}

// Check the input before URL parsing erases dot segments, backslashes or tabs.
const hasRawOriginShape = (value: string): boolean =>
  /^https?:\/\/[^/\\\s@?#]+\/?$/iu.test(value) && !/:\/?$/u.test(value);

const parseOrigin = (value: string, label: string): URL => {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    throw new Error(`${label} is required`);
  }
  if (!hasRawOriginShape(trimmedValue)) {
    throw new Error(`${label} must be an origin without credentials or a path`);
  }

  const url = new URL(trimmedValue);
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !url.hostname ||
    url.hostname.endsWith('.') ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(`${label} must be an origin without credentials or a path`);
  }

  return url;
};

export const normalizeTenantDomain = (value: string): string => {
  const trimmedValue = value.trim().toLowerCase();
  if (!trimmedValue) {
    throw new TenantDomainValidationError('Website address is required.');
  }
  // Keep malformed HTTP(S) prefixes visible to the raw-origin check.
  const originValue =
    /^https?:/u.test(trimmedValue) || trimmedValue.includes('://')
      ? trimmedValue
      : `https://${trimmedValue}`;
  if (!hasRawOriginShape(originValue)) {
    throw new TenantDomainValidationError();
  }

  let url: URL;
  try {
    url = new URL(originValue);
  } catch {
    throw new TenantDomainValidationError();
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !url.hostname ||
    url.hostname.endsWith('.') ||
    url.pathname !== '/' ||
    url.port ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new TenantDomainValidationError();
  }

  return url.hostname;
};

export const deriveTenantPublicOrigin = (primaryDomain: string): string =>
  `https://${normalizeTenantDomain(primaryDomain)}`;

const normalizeLoopbackDevelopmentOrigin = (value: string): null | string => {
  try {
    const url = parseOrigin(value, 'BASE_URL');
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      !isLoopbackHostname(url.hostname)
    ) {
      return null;
    }

    return url.origin;
  } catch {
    return null;
  }
};

export const resolveTenantPublicOrigin = ({
  baseUrl,
  nodeEnvironment,
  primaryDomain,
}: {
  baseUrl: string | undefined;
  nodeEnvironment: string | undefined;
  primaryDomain: string;
}): string => {
  const tenantOrigin = deriveTenantPublicOrigin(primaryDomain);
  const normalizedEnvironment = nodeEnvironment?.trim().toLowerCase();
  const canUseDevelopmentOverride =
    normalizedEnvironment === 'development' || normalizedEnvironment === 'test';

  if (canUseDevelopmentOverride && baseUrl) {
    return normalizeLoopbackDevelopmentOrigin(baseUrl) ?? tenantOrigin;
  }

  return tenantOrigin;
};

export const buildTenantPublicUrl = ({
  baseUrl,
  nodeEnvironment,
  path,
  primaryDomain,
}: {
  baseUrl: string | undefined;
  nodeEnvironment: string | undefined;
  path: string;
  primaryDomain: string;
}): string => {
  const origin = resolveTenantPublicOrigin({
    baseUrl,
    nodeEnvironment,
    primaryDomain,
  });
  const url = new URL(path, `${origin}/`);
  if (url.origin !== origin) {
    throw new Error('Tenant public path must stay on the tenant origin');
  }

  return url.toString();
};
