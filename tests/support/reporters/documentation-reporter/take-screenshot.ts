import { expect, Locator, Page, TestInfo } from '@playwright/test';

const settleScreenshotPage = async (page: Page): Promise<void> => {
  await page.locator('body').waitFor({ state: 'visible' });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
};

const assertNoVisibleLoadingState = async (page: Page): Promise<void> => {
  const visibleLoadingCopy = page
    .getByText(/^\s*Loading(?:\s+.*?)?(?:…|\.{3})\s*$/su)
    .or(
      page.getByRole('status').filter({
        hasText: /(?:^\s*|[.!?]\s+)Loading(?:\s|…|\.{3})/u,
      }),
    )
    .filter({ visible: true });
  const visibleLoadingIndicators = page
    .locator(
      'mat-spinner, mat-progress-spinner[mode="indeterminate"], mat-progress-bar[mode="indeterminate"], progress:not([value]), [role="progressbar"]:not([aria-valuenow]), [role="progressbar"][aria-label^="Loading" i]',
    )
    .filter({ visible: true });
  try {
    await expect(visibleLoadingCopy.or(visibleLoadingIndicators)).toHaveCount(
      0,
    );
  } catch (cause) {
    const messages = await visibleLoadingCopy.allTextContents();
    if (messages.length > 0) {
      throw new Error(
        `Documentation screenshot still contains loading copy: ${messages.join(', ')}`,
        { cause },
      );
    }
    if ((await visibleLoadingIndicators.count()) > 0) {
      throw new Error(
        'Documentation screenshot still contains a loading indicator',
        {
          cause,
        },
      );
    }
    throw cause;
  }
};

export const captureDocumentationScreenshot = async (
  page: Page,
  options: Readonly<{
    cropTo?: Locator;
    focusPoints?: readonly Locator[];
  }> = {},
) => {
  if (options.cropTo) {
    await expect(options.cropTo).toBeVisible();
    await options.cropTo.scrollIntoViewIfNeeded();
  }
  await settleScreenshotPage(page);
  await assertNoVisibleLoadingState(page);
  for (const locator of options.focusPoints ?? []) {
    await expect(locator.first()).toBeVisible();
  }
  if (options.cropTo) {
    await expect(options.cropTo).toBeVisible();
  }
  const animations = options.focusPoints?.length ? 'allow' : 'disabled';
  const capture = () =>
    options.cropTo
      ? options.cropTo.screenshot({ animations })
      : page.screenshot({
          animations,
          style: '.tsqd-parent-container { display: none; }',
        });

  if (!options.focusPoints?.length) return capture();

  // Playwright normally finishes animations during screenshot(), which is
  // too late for the spotlight. Settle motion before measuring instead.
  const paused = await page.evaluateHandle(() => {
    const running = document
      .getAnimations()
      .filter((animation) => animation.playState === 'running');
    const loops = [];
    for (const animation of running) {
      if (
        animation.playbackRate &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime)
      ) {
        animation.finish();
      } else {
        loops.push(animation);
      }
    }
    for (const animation of loops) animation.pause();
    return loops;
  });
  try {
    await settleScreenshotPage(page);
    return await captureSpotlight(
      page,
      options.focusPoints,
      capture,
      options.cropTo,
    );
  } finally {
    try {
      await paused.evaluate((loops) => {
        for (const animation of loops) {
          if (animation.playState === 'paused') animation.play();
        }
      });
    } finally {
      await paused.dispose();
    }
  }
};

const captureSpotlight = async (
  page: Page,
  focusPoints: readonly Locator[],
  capture: () => Promise<Buffer>,
  cropTo?: Locator,
) => {
  const boxes = await Promise.all(
    focusPoints.map(async (locator) => {
      const target = locator.first();
      const box = await target.boundingBox();
      if (box) return box;
      // Angular Material dialog hosts use display: contents, so the visible
      // children have geometry even though the host has no box of its own.
      return target.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const { x, y, width, height } = range.getBoundingClientRect();
        if (!width || !height)
          throw new Error(
            'Documentation screenshot target has no visible bounds',
          );
        return { x, y, width, height };
      });
    }),
  );

  // Use a single top-layer canvas so dialogs and overlapping targets share
  // one dimmer without changing the app's layout, focus styles or z-order.
  const crop = await cropTo?.boundingBox();
  if (cropTo && !crop)
    throw new Error('Documentation crop has no visible bounds');
  const overlay = await page.evaluateHandle(
    ({ targets, bounds }) => {
      // A locator screenshot can extend beyond the viewport. Anchor its mask
      // to the document so scrolling during capture preserves alignment.
      const area = bounds ?? {
        x: 0,
        y: 0,
        width: innerWidth,
        height: innerHeight,
      };
      const canvas = document.createElement('canvas');
      canvas.popover = 'manual';
      canvas.style.cssText =
        'position:fixed;inset:0;margin:0;padding:0;border:0;background:transparent;pointer-events:none;width:100vw;height:100vh;max-width:none;max-height:none';
      if (bounds) {
        Object.assign(canvas.style, {
          position: 'absolute',
          inset: 'auto',
          left: `${area.x + scrollX}px`,
          top: `${area.y + scrollY}px`,
          width: `${area.width}px`,
          height: `${area.height}px`,
        });
      }
      canvas.width = Math.ceil(area.width * devicePixelRatio);
      canvas.height = Math.ceil(area.height * devicePixelRatio);
      const context = canvas.getContext('2d');
      if (!context)
        throw new Error('Documentation spotlight needs a 2D canvas');
      context.scale(devicePixelRatio, devicePixelRatio);
      context.fillStyle = 'rgb(15 19 35 / 38%)';
      context.fillRect(0, 0, area.width, area.height);
      context.translate(-area.x, -area.y);
      context.globalCompositeOperation = 'destination-out';
      context.fillStyle = 'black';
      const padding = 6;
      for (const { x, y, width, height } of targets) {
        context.beginPath();
        context.roundRect(
          x - padding,
          y - padding,
          width + 2 * padding,
          height + 2 * padding,
          14,
        );
        context.fill();
      }
      document.body.append(canvas);
      try {
        canvas.showPopover();
        return canvas;
      } catch (error) {
        canvas.remove();
        throw error;
      }
    },
    { targets: boxes, bounds: crop },
  );
  try {
    return await capture();
  } finally {
    try {
      await overlay.evaluate((canvas) => canvas.remove());
    } finally {
      await overlay.dispose();
    }
  }
};

export async function takeScreenshot(
  testInfo: TestInfo,
  locators: Locator | Locator[],
  page: Page,
  caption: string,
  options: Readonly<{ cropTo?: Locator }> = {},
) {
  const normalizedCaption = caption.trim();
  if (!normalizedCaption) {
    throw new Error('Documentation screenshots require a caption.');
  }

  await settleScreenshotPage(page);
  const focusPoints = Array.isArray(locators) ? locators : [locators];

  for (const locator of focusPoints) {
    await locator.first().evaluate((target) => {
      target.scrollIntoView({ behavior: 'instant', block: 'center' });
    });
  }

  await testInfo.attach('image', {
    body: await captureDocumentationScreenshot(page, {
      ...options,
      focusPoints,
    }),
    contentType: 'image/png',
  });
  await testInfo.attach('image-caption', { body: normalizedCaption });
}
