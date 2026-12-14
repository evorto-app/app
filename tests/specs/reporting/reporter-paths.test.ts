import { PNG } from 'pngjs';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Suite, TestCase, TestResult } from '@playwright/test/reporter';

import DocumentationReporter from '../../support/reporters/documentation-reporter';
import {
  captureDocumentationScreenshot,
  takeScreenshot,
} from '../../support/reporters/documentation-reporter/take-screenshot';
import { resolveDocsImageOutputDirectory } from '../../support/utils/doc-screenshot';

type ReporterTestCaseInput = Pick<TestCase, 'title'> &
  Partial<Pick<TestCase, 'id' | 'location' | 'titlePath'>>;

const createReporterSuiteNode = (
  type: Suite['type'],
  title: string,
  parent?: Suite,
  location?: Suite['location'],
): Suite => {
  const project = test.info().project;
  const suite: Suite = {
    allTests: () => [
      ...suite.tests,
      ...suite.suites.flatMap((child) => child.allTests()),
    ],
    entries: () => [...suite.suites, ...suite.tests],
    project: () => (type === 'root' ? undefined : project),
    titlePath: () =>
      suite.parent ? [...suite.parent.titlePath(), title] : [title],
    ...(location ? { location } : {}),
    ...(parent ? { parent } : {}),
    suites: [],
    tests: [],
    title,
    type,
  };
  parent?.suites.push(suite);
  return suite;
};

const createReporterTestCase = (
  input: ReporterTestCaseInput,
  result?: TestResult,
): TestCase => {
  const location = input.location ?? {
    column: 1,
    file: test.info().file,
    line: 1,
  };
  const root = createReporterSuiteNode('root', '');
  const project = createReporterSuiteNode(
    'project',
    test.info().project.name,
    root,
  );
  let parent = createReporterSuiteNode(
    'file',
    location.file,
    project,
    location,
  );
  const requestedTitlePath = input.titlePath?.() ?? [];
  const fileIndex = requestedTitlePath.indexOf(location.file);
  const describeTitles =
    fileIndex < 0 ? [] : requestedTitlePath.slice(fileIndex + 1, -1);
  for (const title of describeTitles) {
    parent = createReporterSuiteNode('describe', title, parent, location);
  }
  const results = result ? [result] : [];
  const testCase: TestCase = {
    ok: () => results.every((entry) => entry.status === 'passed'),
    outcome: () =>
      results.length === 0
        ? 'skipped'
        : results.every((entry) => entry.status === 'passed')
          ? 'expected'
          : 'unexpected',
    titlePath: () => [...parent.titlePath(), input.title],
    annotations: result?.annotations ?? [],
    expectedStatus: 'passed',
    id: input.id ?? `${location.file}:${location.line}:${input.title}`,
    location,
    parent,
    repeatEachIndex: 0,
    results,
    retries: 0,
    tags: input.title.match(/@\S+/gu) ?? [],
    timeout: 30_000,
    title: input.title,
    type: 'test',
  };
  parent.tests.push(testCase);
  return testCase;
};

const createReporterTestResult = (
  attachments: TestResult['attachments'],
): TestResult => ({
  annotations: [],
  attachments,
  duration: 0,
  errors: [],
  parallelIndex: 0,
  retry: 0,
  startTime: new Date(0),
  status: 'passed',
  stderr: [],
  stdout: [],
  steps: [],
  workerIndex: 0,
});

const createReporterSuite = (tests: TestCase[] = []): Suite => {
  const root = createReporterSuiteNode('root', '');
  for (const testCase of tests) {
    let project = testCase.parent;
    while (project.parent && project.parent.type !== 'root') {
      project = project.parent;
    }
    if (project.type !== 'project') {
      throw new Error(
        'Expected the reporter test fixture to have a project suite',
      );
    }
    if (!root.suites.includes(project)) {
      project.parent = root;
      root.suites.push(project);
    }
  }
  return root;
};

const beginReporter = (
  reporter: DocumentationReporter,
  tests: TestCase[] = [],
): void => {
  reporter.onBegin(test.info().config, createReporterSuite(tests));
};

const endReporter = (reporter: DocumentationReporter) =>
  reporter.onEnd({ duration: 0, startTime: new Date(0), status: 'passed' });

test('documentation screenshots wait for active view transitions', async ({
  page,
}) => {
  test.setTimeout(5_000);

  await page.setContent(`
    <style>
      ::view-transition-group(root) {
        animation-duration: 10s;
      }
      @keyframes pulse {
        from { opacity: 0.8; }
        to { opacity: 1; }
      }
      #infinite-animation {
        animation: pulse 1s linear infinite alternate;
      }
    </style>
    <main>Before navigation</main>
    <div id="infinite-animation">Keeps animating</div>
  `);

  const supportsViewTransitions = await page.evaluate(
    () => typeof document.startViewTransition === 'function',
  );
  expect(supportsViewTransitions).toBe(true);

  await page.evaluate(() => {
    const transition = document.startViewTransition(() => {
      const main = document.querySelector('main');
      if (!main) throw new Error('Expected the screenshot test content');
      main.textContent = 'After navigation';
    });

    void transition.finished.then(() => {
      document.body.dataset['viewTransitionFinished'] = 'true';
    });
  });

  await page.waitForFunction(() =>
    document.getAnimations().some((animation) => {
      const effect = animation.effect;
      return (
        effect instanceof KeyframeEffect &&
        (effect.pseudoElement?.startsWith('::view-transition') ?? false)
      );
    }),
  );

  await captureDocumentationScreenshot(page);

  await expect(page.locator('main')).toHaveText('After navigation');
  await expect(page.locator('body')).toHaveAttribute(
    'data-view-transition-finished',
    'true',
  );
  expect(
    await page
      .locator('#infinite-animation')
      .evaluate((element) =>
        element
          .getAnimations()
          .some((animation) => animation.playState === 'running'),
      ),
  ).toBe(true);
});

test('documentation screenshots reject visible loading copy', async ({
  page,
}) => {
  await page.setContent('<main>Loading roles…</main>');

  await expect(captureDocumentationScreenshot(page)).rejects.toThrow(
    'Documentation screenshot still contains loading copy: Loading roles…',
  );
});

for (const loadingState of [
  {
    name: 'formatted plain loading copy',
    html: '<h2>\n  Loading\n roles…\n</h2>',
  },
  {
    name: 'compound discount settings copy',
    html: '<p role="status">\n  Loading discount settings. Saving is available when they finish loading.\n</p>',
  },
  {
    name: 'compound selected roles copy',
    html: '<p role="status">Loading organization roles. Selected roles can still be removed.</p>',
  },
  {
    name: 'saved result followed by a loading sentence',
    html: '<p role="status">Review saved. Loading the latest receipt lists…</p>',
  },
  {
    name: 'accessible transfer spinner',
    html: '<mat-spinner role="progressbar" aria-label="Loading transfer" style="display:block;width:40px;height:40px"></mat-spinner>',
  },
  {
    name: 'unlabelled indeterminate progress bar',
    html: '<div role="progressbar" style="width:100px;height:4px"></div>',
  },
  {
    name: 'indeterminate location progress bar',
    html: '<mat-progress-bar mode="indeterminate" aria-label="Loading location" style="display:block;width:100px;height:4px"></mat-progress-bar>',
  },
  {
    name: 'native indeterminate progress',
    html: '<progress aria-label="Loading file"></progress>',
  },
]) {
  test(`documentation screenshots reject ${loadingState.name}`, async ({
    page,
  }) => {
    await page.setContent(`<main>${loadingState.html}</main>`);
    await expect(captureDocumentationScreenshot(page)).rejects.toThrow(
      'Documentation screenshot still contains',
    );
  });
}

test('documentation screenshots ignore hidden loading states and ordinary settled content', async ({
  page,
}) => {
  await page.setContent(`
    <main>
      <p>The word Loading appears in the instructions.</p>
      <h2>Loading dock access.</h2>
      <p role="status">Roles loaded. Ready to edit.</p>
      <div role="progressbar" aria-label="Profile completeness" aria-valuenow="40" aria-valuemin="0" aria-valuemax="100" style="width:100px;height:20px">40%</div>
      <p hidden>Loading organization roles. Selected roles can still be removed.</p>
      <div style="display:none"><mat-spinner role="progressbar" aria-label="Loading transfer" style="display:block;width:40px;height:40px"></mat-spinner></div>
      <div role="progressbar" style="visibility:hidden;width:100px;height:4px"></div>
    </main>
  `);

  const screenshot = await captureDocumentationScreenshot(page);
  expect(screenshot.length).toBeGreaterThan(0);
});

test('guide spotlights keep overlapping targets bright and leave no dimmer behind', async ({
  page,
}) => {
  await page.setContent(`
    <style>
      body { margin: 0; background: white }
      main { position: relative; width: 240px; height: 120px; margin: 30px }
      div { position: absolute; top: 30px; width: 80px; height: 60px }
    </style>
    <main><div style="left:30px"></div><div style="left:90px"></div></main>
  `);
  const cropTo = page.locator('main');
  const original = await captureDocumentationScreenshot(page, { cropTo });
  const image = PNG.sync.read(
    await captureDocumentationScreenshot(page, {
      cropTo,
      focusPoints: [page.locator('div').first(), page.locator('div').last()],
    }),
  );
  const red = (x: number, y: number) => image.data[4 * (y * image.width + x)];
  expect(red(10, 10)).toBeCloseTo(164, -1);
  expect(red(25, 25)).toEqual(red(10, 10));
  expect(red(26, 60)).toBe(255);
  expect(red(50, 60)).toBe(255);
  expect(red(100, 60)).toBe(255);
  expect(red(150, 60)).toBe(255);
  await expect(page.locator('canvas')).toHaveCount(0);
  expect(await captureDocumentationScreenshot(page, { cropTo })).toEqual(
    original,
  );
});

test('guide spotlights cover visible children of a boxless dialog host', async ({
  page,
}) => {
  await page.setContent(`
    <div role="dialog" style="display:contents">
      <section style="position:fixed;inset:40px auto auto 40px;width:100px;height:60px;background:white"></section>
    </div>
  `);
  const image = PNG.sync.read(
    await captureDocumentationScreenshot(page, {
      focusPoints: [page.getByRole('dialog')],
    }),
  );
  expect(image.data[4 * (70 * image.width + 90)]).toBe(255);
  expect(image.data[0]).toBeCloseTo(164, -1);
});

test('guide spotlights follow the settled control and resume looping animations', async ({
  page,
}) => {
  await page.setContent(`
    <style>
      @keyframes slide { from { transform: translateX(0) } to { transform: translateX(200px) } }
      section { position:fixed;top:40px;left:40px;width:60px;height:60px;background:white;animation:slide 30s forwards }
      aside { animation:slide 5s infinite }
    </style>
    <section></section><aside></aside>
  `);
  const image = PNG.sync.read(
    await captureDocumentationScreenshot(page, {
      focusPoints: [page.locator('section')],
    }),
  );
  expect(image.data[4 * (70 * image.width + 270)]).toBe(255);
  expect(image.data[4 * (70 * image.width + 70)]).toBeCloseTo(164, -1);
  expect(
    await page
      .locator('aside')
      .evaluate((element) => element.getAnimations()[0]?.playState),
  ).toBe('running');
});

test('guide spotlights cover a crop taller than the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 300 });
  await page.setContent(`
    <main style="margin-top:500px;position:relative;height:900px;background:white">
      <section style="position:absolute;top:740px;left:40px;width:60px;height:60px"></section>
    </main>
  `);
  const image = PNG.sync.read(
    await captureDocumentationScreenshot(page, {
      cropTo: page.locator('main'),
      focusPoints: [page.locator('section')],
    }),
  );
  expect(image.height).toBe(900);
  for (const y of [10, 450, 890]) {
    expect(image.data[4 * (y * image.width + 70)]).toBeCloseTo(164, -1);
  }
  expect(image.data[4 * (770 * image.width + 70)]).toBe(255);
});

test('documentation screenshot rejection restores every highlighted element', async ({
  page,
}, testInfo) => {
  await page.setContent(`
    <main>
      <p>Loading roles…</p>
      <button id="first" style="outline: 2px solid blue; z-index: 3">First</button>
      <button id="second" style="outline: 1px dotted green; z-index: 7">Second</button>
    </main>
  `);
  const focusPoints = [page.locator('#first'), page.locator('#second')];
  const originalStyles = await Promise.all(
    focusPoints.map((locator) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outline: style.outline, zIndex: style.zIndex };
      }),
    ),
  );

  await expect(
    takeScreenshot(testInfo, focusPoints, page, 'Review the available actions'),
  ).rejects.toThrow(
    'Documentation screenshot still contains loading copy: Loading roles…',
  );

  for (const [index, locator] of focusPoints.entries()) {
    expect(
      await locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outline: style.outline, zIndex: style.zIndex };
      }),
    ).toEqual(originalStyles[index]);
    await expect(locator).not.toHaveAttribute('data-docs-prev-outline');
    await expect(locator).not.toHaveAttribute('data-docs-prev-z-index');
  }
});

test('documentation reporter respects DOCS_* env and writes files', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-out');
  const imgsRoot = testInfo.outputPath('docs-img');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const reporter = new DocumentationReporter();
  beginReporter(reporter);

  // create a fake test with attachments
  const title =
    'Sample Journey @finance @track(playwright-specs-track-linking_20260126) @req(REPORTER-PATHS-TEST-01)';
  const slug = 'sample-journey';
  const png = Buffer.from([137, 80, 78, 71]); // not a valid PNG, but enough for file write
  const result = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from('Hello world'),
    },
    { name: 'image', contentType: 'image/png', body: png },
    {
      name: 'image-caption',
      contentType: 'text/plain',
      body: Buffer.from('An image'),
    },
  ]);

  const testCase = createReporterTestCase({ title }, result);
  reporter.onTestEnd(testCase, result);
  await endReporter(reporter);

  const mdPath = path.join(docsRoot, slug, 'page.md');
  expect(fs.existsSync(mdPath)).toBeTruthy();
  const md = fs.readFileSync(mdPath, 'utf-8');
  expect(md).toContain('title: Sample Journey');
  expect(md).toContain('\n---\n\n# Sample Journey\n\nHello world');
  expect(md.match(/^# .+$/gm)).toEqual(['# Sample Journey']);
  expect(md).not.toContain('@track(');
  expect(md).not.toContain('@req(');
  // image written into images root under slug folder
  const imgDir = path.join(imgsRoot, slug);
  const imgs = fs.existsSync(imgDir) ? fs.readdirSync(imgDir) : [];
  expect(imgs.some((f) => f.endsWith('.png'))).toBeTruthy();
});

test('doc screenshot helper resolves DOCS_IMG_OUT_DIR at call time', async ({}, testInfo) => {
  const previous = process.env['DOCS_IMG_OUT_DIR'];
  const imgsRoot = testInfo.outputPath('docs-img-call-time');
  delete process.env['DOCS_IMG_OUT_DIR'];

  try {
    expect(resolveDocsImageOutputDirectory()).toBe(
      path.resolve('test-results/docs/images'),
    );

    process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;
    expect(resolveDocsImageOutputDirectory()).toBe(imgsRoot);
  } finally {
    if (previous === undefined) {
      delete process.env['DOCS_IMG_OUT_DIR'];
    } else {
      process.env['DOCS_IMG_OUT_DIR'] = previous;
    }
  }
});

test('documentation reporter clears docs/image roots on begin', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-out3');
  const imgsRoot = testInfo.outputPath('docs-img3');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const staleDocPath = path.join(docsRoot, 'stale', 'page.md');
  const staleImagePath = path.join(imgsRoot, 'stale', 'image.png');
  fs.mkdirSync(path.dirname(staleDocPath), { recursive: true });
  fs.mkdirSync(path.dirname(staleImagePath), { recursive: true });
  fs.writeFileSync(staleDocPath, 'stale doc');
  fs.writeFileSync(staleImagePath, 'stale image');

  const reporter = new DocumentationReporter();
  beginReporter(reporter);

  expect(fs.existsSync(staleDocPath)).toBe(false);
  expect(fs.existsSync(staleImagePath)).toBe(false);
  expect(fs.existsSync(docsRoot)).toBe(true);
  expect(fs.existsSync(imgsRoot)).toBe(true);
});

test('documentation reporter fails when a selected docs group produces no content', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-incomplete');
  const imgsRoot = testInfo.outputPath('docs-incomplete-images');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;
  const fakeFilePath = path.join(
    process.cwd(),
    'tests/docs/events/incomplete.doc.ts',
  );
  const incompleteTest = createReporterTestCase({
    id: 'incomplete-doc-test',
    location: { column: 1, file: fakeFilePath, line: 10 },
    title: 'Incomplete documentation journey',
    titlePath: () => ['', 'docs', fakeFilePath, 'Incomplete journey'],
  });

  const reporter = new DocumentationReporter();
  beginReporter(reporter, [incompleteTest]);
  await expect(endReporter(reporter)).resolves.toEqual({ status: 'failed' });
  expect(
    fs.existsSync(
      path.join(docsRoot, 'incomplete-documentation-journey', 'page.md'),
    ),
  ).toBe(false);
});

test('documentation reporter leaves docs/image roots untouched in list-only mode', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-out6');
  const imgsRoot = testInfo.outputPath('docs-img6');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const staleDocPath = path.join(docsRoot, 'stale', 'page.md');
  const staleImagePath = path.join(imgsRoot, 'stale', 'image.png');
  fs.mkdirSync(path.dirname(staleDocPath), { recursive: true });
  fs.mkdirSync(path.dirname(staleImagePath), { recursive: true });
  fs.writeFileSync(staleDocPath, 'stale doc');
  fs.writeFileSync(staleImagePath, 'stale image');

  const reporter = new DocumentationReporter({ listOnly: true });
  beginReporter(reporter);
  await endReporter(reporter);

  expect(fs.readFileSync(staleDocPath, 'utf-8')).toBe('stale doc');
  expect(fs.readFileSync(staleImagePath, 'utf-8')).toBe('stale image');
});

test('front matter normalization with permissions callout', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-out2');
  const imgsRoot = testInfo.outputPath('docs-img2');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const reporter = new DocumentationReporter();
  beginReporter(reporter);

  const title = 'Permissions Journey';
  const slug = title.toLowerCase().replaceAll(' ', '-');
  const mdBlock = `---\nPermissions:\n - admin:manageRoles\n - events:seeDrafts\n---\nBody text`;
  const result = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from(mdBlock),
    },
  ]);

  reporter.onTestEnd(createReporterTestCase({ title }, result), result);
  await endReporter(reporter);

  const mdPath = path.join(docsRoot, slug, 'page.md');
  const md = fs.readFileSync(mdPath, 'utf-8');
  expect(md.startsWith('---\ntitle:')).toBeTruthy();
  expect(md).toContain('Who can do this');
  expect(md).toContain('- Manage roles');
  expect(md).toContain('- See draft events');
  expect(md).not.toContain('admin:manageRoles');
  expect(md).not.toContain('events:seeDrafts');
  expect(md).toContain('Body text');
});

test('documentation reporter rejects an authored page title', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-authored-title');
  const imgsRoot = testInfo.outputPath('docs-authored-title-images');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const reporter = new DocumentationReporter();
  beginReporter(reporter);

  const result = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from('# Authored title\n\nBody text'),
    },
  ]);
  expect(() =>
    reporter.onTestEnd(
      createReporterTestCase({ title: 'Reporter-owned title' }, result),
      result,
    ),
  ).toThrow(
    'Generated documentation owns the page title; documentation source must not add another level-one heading.',
  );
});

test('documentation reporter emits one markdown file per describe block', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-out4');
  const imgsRoot = testInfo.outputPath('docs-img4');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const reporter = new DocumentationReporter();
  beginReporter(reporter);

  const fakeFilePath =
    '/Users/hedde/code/evorto/tests/docs/events/register.doc.ts';
  const resultA = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from('First section content'),
    },
  ]);
  const resultB = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from('Second section content'),
    },
  ]);

  reporter.onTestEnd(
    createReporterTestCase(
      {
        location: { column: 1, file: fakeFilePath, line: 10 },
        titlePath: () => [
          '',
          'docs',
          fakeFilePath,
          'Registration docs',
          'Register for a free event',
        ],
        title:
          'Register for a free event @track(playwright-specs-track-linking_20260126) @doc(REGISTER-DOC-01)',
      },
      resultA,
    ),
    resultA,
  );
  reporter.onTestEnd(
    createReporterTestCase(
      {
        location: { column: 1, file: fakeFilePath, line: 20 },
        titlePath: () => [
          '',
          'docs',
          fakeFilePath,
          'Registration docs',
          'Register for a paid event',
        ],
        title:
          'Register for a paid event @track(playwright-specs-track-linking_20260126) @doc(REGISTER-DOC-02)',
      },
      resultB,
    ),
    resultB,
  );
  await endReporter(reporter);

  const mdPath = path.join(docsRoot, 'registration-docs', 'page.md');
  expect(fs.existsSync(mdPath)).toBe(true);
  const md = fs.readFileSync(mdPath, 'utf-8');
  expect(md).toContain('title: Registration docs');
  expect(md.match(/^# .+$/gm)).toEqual(['# Registration docs']);
  expect(md).toContain('## Register for a free event');
  expect(md).toContain('## Register for a paid event');
  expect(md).toContain('First section content');
  expect(md).toContain('Second section content');

  const entries = fs.readdirSync(docsRoot, { withFileTypes: true });
  const docDirectories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  expect(docDirectories).toEqual(['registration-docs']);
});

test('two tests in one describe block share one markdown file', async ({}, testInfo) => {
  const docsRoot = testInfo.outputPath('docs-out5');
  const imgsRoot = testInfo.outputPath('docs-img5');
  process.env['DOCS_OUT_DIR'] = docsRoot;
  process.env['DOCS_IMG_OUT_DIR'] = imgsRoot;

  const reporter = new DocumentationReporter();
  beginReporter(reporter);

  const fakeFilePath =
    '/Users/hedde/code/evorto/tests/docs/events/checkout.doc.ts';
  const checkoutDescribe = 'Checkout flow docs';
  const resultB = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from('Confirm checkout section'),
    },
  ]);
  const resultA = createReporterTestResult([
    {
      name: 'markdown',
      contentType: 'text/markdown',
      body: Buffer.from('Open checkout section'),
    },
  ]);

  reporter.onTestEnd(
    createReporterTestCase(
      {
        location: { column: 1, file: fakeFilePath, line: 10 },
        titlePath: () => [
          '',
          'docs',
          fakeFilePath,
          checkoutDescribe,
          'Open checkout',
        ],
        title:
          'Open checkout @track(playwright-specs-track-linking_20260126) @doc(CHECKOUT-DOC-01)',
      },
      resultA,
    ),
    resultA,
  );

  reporter.onTestEnd(
    createReporterTestCase(
      {
        location: { column: 1, file: fakeFilePath, line: 20 },
        titlePath: () => [
          '',
          'docs',
          fakeFilePath,
          checkoutDescribe,
          'Confirm checkout payment',
        ],
        title:
          'Confirm checkout payment @track(playwright-specs-track-linking_20260126) @doc(CHECKOUT-DOC-02)',
      },
      resultB,
    ),
    resultB,
  );
  await endReporter(reporter);

  const mdPath = path.join(docsRoot, 'checkout-flow-docs', 'page.md');
  expect(fs.existsSync(mdPath)).toBe(true);
  const md = fs.readFileSync(mdPath, 'utf-8');
  expect(md).toContain('title: Checkout flow docs');
  expect(md.match(/^# .+$/gm)).toEqual(['# Checkout flow docs']);
  expect(md).toContain('## Open checkout');
  expect(md).toContain('## Confirm checkout payment');
  expect(md).toContain('Open checkout section');
  expect(md).toContain('Confirm checkout section');

  const docDirectories = fs
    .readdirSync(docsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  expect(docDirectories).toEqual(['checkout-flow-docs']);
});
