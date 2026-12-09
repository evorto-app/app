import type { BrowserContext, Page } from '@playwright/test';

import { observeCleanupProgress } from './cleanup-progress';

export const closeApplicationPages = async (
  context: Pick<BrowserContext, 'pages'>,
): Promise<void> => {
  const errors: unknown[] = [];
  const attempted = new Set<Page>();
  for (;;) {
    const pages = context.pages().filter((page) => !attempted.has(page));
    if (pages.length === 0) break;
    for (const page of pages) {
      attempted.add(page);
      if (page.isClosed()) continue;
      try {
        // Chromium can acknowledge Target.closeTarget before the target closes
        // if the replacement document has only reached commit.
        await observeCleanupProgress('application document discard', () =>
          page.goto('about:blank', { timeout: 30_000, waitUntil: 'load' }),
        );
      } catch (error) {
        if (!page.isClosed()) errors.push(error);
      }
      if (page.isClosed()) continue;
      try {
        await observeCleanupProgress('browser page closure', () =>
          page.close(),
        );
        if (!page.isClosed())
          errors.push(new Error('Application page remains open'));
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, 'Application page cleanup failed');
};

export const closeApplicationContext = async (
  context: Pick<BrowserContext, 'close' | 'isClosed' | 'pages'>,
): Promise<void> => {
  try {
    await closeApplicationPages(context);
  } catch (pageError) {
    try {
      await closeContext(context);
    } catch (contextError) {
      throw new AggregateError(
        [pageError, contextError],
        'Application context cleanup failed',
        { cause: contextError },
      );
    }
    throw pageError;
  }
  await closeContext(context);
};

const closeContext = async (
  context: Pick<BrowserContext, 'close' | 'isClosed'>,
): Promise<void> => {
  await observeCleanupProgress('browser context closure', () =>
    context.close(),
  );
  if (!context.isClosed()) throw new Error('Application context remains open');
};
