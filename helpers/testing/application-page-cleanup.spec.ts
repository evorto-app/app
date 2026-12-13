import { expect, it, vi } from 'vitest';

import { closeApplicationContext } from '../../tests/support/utils/application-page-cleanup';

it('closes the owned context when its page inventory fails', async () => {
  const failure = new Error('Page inventory failed');
  const context = {
    close: vi.fn(async () => {}),
    isClosed: () => true,
    pages: () => {
      throw failure;
    },
  };

  await expect(closeApplicationContext(context)).rejects.toBe(failure);
  expect(context.close).toHaveBeenCalledOnce();
});

it('retains both page cleanup and context disposal failures', async () => {
  const pageFailure = new Error('Page inventory failed');
  const contextFailure = new Error('Context disposal failed');
  const context = {
    close: vi.fn(async () => {
      throw contextFailure;
    }),
    isClosed: () => false,
    pages: () => {
      throw pageFailure;
    },
  };

  await expect(closeApplicationContext(context)).rejects.toMatchObject({
    errors: [pageFailure, contextFailure],
  });
  expect(context.close).toHaveBeenCalledOnce();
});
