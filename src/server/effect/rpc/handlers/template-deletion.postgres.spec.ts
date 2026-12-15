import { createId } from '@db/create-id';
import { databaseLayer } from '@db/database.layer';
import { createNodePgPoolConfig } from '@db/pg-connection-config';
import { relations } from '@db/relations';
import {
  addonToTemplateRegistrationOptions,
  eventAddons,
  eventInstances,
  eventRegistrationOptions,
  eventTemplateCategories,
  eventTemplates,
  templateEventAddons,
  templateRegistrationOptionDiscounts,
  templateRegistrationOptions,
  templateRegistrationQuestions,
  tenants,
  users,
  usersToTenants,
} from '@db/schema';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from '@effect/vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Pool, type PoolClient } from 'pg';

import { type Permission } from '../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../shared/rpc-contracts/app-rpcs';
import { EventsCreate } from '../../../../shared/rpc-contracts/app-rpcs/events.rpcs';
import { TemplateCategoriesDelete } from '../../../../shared/rpc-contracts/app-rpcs/template-categories.rpcs';
import {
  TemplatesCreate,
  TemplatesDelete,
} from '../../../../shared/rpc-contracts/app-rpcs/templates.rpcs';
import { eventLifecycleHandlers } from './events/events-lifecycle.handlers';
import { RpcAccess } from './shared/rpc-access.service';
import { templateCategoryHandlers } from './template-categories.handlers';
import { templateHandlers } from './templates.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

interface Fixture {
  addonId: string;
  categoryId: string;
  emptyCategoryId: string;
  eventId: string;
  optionId: string;
  templateId: string;
  tenantId: string;
  unusedTemplateId: string;
  userId: string;
}

type TestDatabase = NodePgDatabase<typeof relations>;

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: { DATABASE_TLS_REQUIRED: 'false', DATABASE_URL: databaseUrl },
  }),
);
const runtimeLayer = Layer.mergeAll(
  databaseLayer.pipe(Layer.provide(configLayer)),
  RpcAccess.Default,
);

const icon = { iconColor: 0, iconName: 'calendar:fas' } as const;

const insertTemplateGraph = async (
  database: TestDatabase,
  fixture: Fixture,
  templateId: string,
  optionId: string,
  addonId: string,
) => {
  await database.insert(eventTemplates).values({
    categoryId: fixture.categoryId,
    description: 'Template for deletion tests',
    icon,
    id: templateId,
    tenantId: fixture.tenantId,
    title: `Template ${templateId}`,
  });
  await database.insert(templateRegistrationOptions).values({
    closeRegistrationOffset: 1,
    id: optionId,
    isPaid: false,
    openRegistrationOffset: 168,
    organizingRegistration: false,
    price: 0,
    spots: 10,
    templateId,
    title: 'Participant',
  });
  await database.insert(templateRegistrationOptionDiscounts).values({
    discountedPrice: 0,
    discountType: 'esnCard',
    registrationOptionId: optionId,
    templateId,
  });
  await database.insert(templateRegistrationQuestions).values({
    registrationOptionId: optionId,
    templateId,
    title: 'Dietary needs',
  });
  await database.insert(templateEventAddons).values({
    allowMultiple: false,
    allowPurchaseBeforeEvent: false,
    allowPurchaseDuringEvent: false,
    allowPurchaseDuringRegistration: true,
    id: addonId,
    isPaid: false,
    maxQuantityPerUser: 1,
    price: 0,
    templateId,
    title: 'T-shirt',
    totalAvailableQuantity: 5,
  });
  await database.insert(addonToTemplateRegistrationOptions).values({
    addonId,
    includedQuantity: 1,
    optionalPurchaseQuantity: 0,
    registrationOptionId: optionId,
    templateId,
  });
};

const insertFixture = async (database: TestDatabase): Promise<Fixture> => {
  const fixture = {
    addonId: createId(),
    categoryId: createId(),
    emptyCategoryId: createId(),
    eventId: createId(),
    optionId: createId(),
    templateId: createId(),
    tenantId: createId(),
    unusedTemplateId: createId(),
    userId: createId(),
  } satisfies Fixture;
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  await database.insert(tenants).values({
    domain: `${fixture.tenantId}.template-deletion.example`,
    id: fixture.tenantId,
    name: 'Template deletion',
  });
  await database.insert(users).values({
    auth0Id: `auth0|${fixture.userId}`,
    communicationEmail: `${fixture.userId}.contact@example.com`,
    email: `${fixture.userId}.login@example.com`,
    firstName: 'Template',
    id: fixture.userId,
    lastName: 'Manager',
  });
  await database
    .insert(usersToTenants)
    .values({ tenantId: fixture.tenantId, userId: fixture.userId });
  await database.insert(eventTemplateCategories).values([
    {
      icon,
      id: fixture.categoryId,
      tenantId: fixture.tenantId,
      title: 'With templates',
    },
    {
      icon,
      id: fixture.emptyCategoryId,
      tenantId: fixture.tenantId,
      title: 'Empty',
    },
  ]);
  // The used template has an event; the unused one does not.
  await insertTemplateGraph(
    database,
    fixture,
    fixture.templateId,
    fixture.optionId,
    fixture.addonId,
  );
  await insertTemplateGraph(
    database,
    fixture,
    fixture.unusedTemplateId,
    createId(),
    createId(),
  );
  await database.insert(eventInstances).values({
    creatorId: fixture.userId,
    description: 'Created from the template',
    end: new Date(now + 8 * day),
    icon,
    id: fixture.eventId,
    start: new Date(now + 7 * day),
    templateId: fixture.templateId,
    tenantId: fixture.tenantId,
    title: 'Created from the template',
  });
  return fixture;
};

const cleanFixture = async (database: TestDatabase, fixture: Fixture) => {
  const { tenantId } = fixture;
  // Events created from the templates by the tests bring their own options
  // and add-ons.
  const tenantEvents = database
    .select({ id: eventInstances.id })
    .from(eventInstances)
    .where(eq(eventInstances.tenantId, tenantId));
  await database
    .delete(eventRegistrationOptions)
    .where(inArray(eventRegistrationOptions.eventId, tenantEvents));
  await database
    .delete(eventAddons)
    .where(inArray(eventAddons.eventId, tenantEvents));
  await database
    .delete(eventInstances)
    .where(eq(eventInstances.tenantId, tenantId));
  await database
    .delete(templateRegistrationOptions)
    .where(eq(templateRegistrationOptions.templateId, fixture.templateId));
  await database
    .delete(templateRegistrationOptions)
    .where(
      eq(templateRegistrationOptions.templateId, fixture.unusedTemplateId),
    );
  await database
    .delete(eventTemplates)
    .where(eq(eventTemplates.tenantId, tenantId));
  await database
    .delete(eventTemplateCategories)
    .where(eq(eventTemplateCategories.tenantId, tenantId));
  await database
    .delete(usersToTenants)
    .where(eq(usersToTenants.tenantId, tenantId));
  await database.delete(users).where(eq(users.id, fixture.userId));
  await database.delete(tenants).where(eq(tenants.id, tenantId));
};

const requestContext = (fixture: Fixture, permissions: readonly Permission[]) =>
  ({
    authData: {},
    authenticated: true,
    permissions,
    tenant: {
      cancellationDeadlineHoursBeforeStart: 120,
      currency: 'EUR',
      defaultLocation: undefined,
      discountProviders: { esnCard: { config: {}, status: 'disabled' } },
      domain: `${fixture.tenantId}.template-deletion.example`,
      id: fixture.tenantId,
      maxActiveRegistrationsPerUser: 0,
      name: 'Template deletion',
      receiptSettings: { allowOther: false, receiptCountries: ['DE'] },
      refundFeesOnCancellation: true,
      stripeAccountId: null,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 0,
    },
    user: {
      auth0Id: `auth0|${fixture.userId}`,
      communicationEmail: `${fixture.userId}.contact@example.com`,
      email: `${fixture.userId}.login@example.com`,
      firstName: 'Template',
      homeTenantId: undefined,
      homeTenantName: undefined,
      iban: undefined,
      id: fixture.userId,
      lastName: 'Manager',
      paypalEmail: undefined,
      permissions,
      roleIds: [],
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

const requestBase = {
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  requestId: RpcMessage.RequestId(1),
};

const outcomeOf = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    Layer.Success<typeof runtimeLayer> | RpcRequestContext
  >,
  context: RpcRequestContextShape,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.match({
        onFailure: (error) => ({ error, status: 'failure' as const }),
        onSuccess: () => ({ status: 'success' as const }),
      }),
      Effect.provide(
        Layer.mergeAll(runtimeLayer, Layer.succeed(RpcRequestContext, context)),
      ),
    ),
  );

const deleteTemplate = (context: RpcRequestContextShape, id: string) =>
  outcomeOf(
    templateHandlers['templates.delete'](
      { id },
      {
        ...requestBase,
        rpc: TemplatesDelete.middleware(RpcRequestContextMiddleware),
      },
    ),
    context,
  );

const deleteCategory = (context: RpcRequestContextShape, id: string) =>
  outcomeOf(
    templateCategoryHandlers['templateCategories.delete'](
      { id },
      {
        ...requestBase,
        rpc: TemplateCategoriesDelete.middleware(RpcRequestContextMiddleware),
      },
    ),
    context,
  );

const saveTemplateIn = (context: RpcRequestContextShape, categoryId: string) =>
  outcomeOf(
    templateHandlers['templates.create'](
      {
        addOns: [],
        categoryId,
        description: '<p>Useful event template description</p>',
        icon,
        location: null,
        planningTips: null,
        questions: [],
        registrationOptions: [
          {
            cancellationDeadlineHoursBeforeStart: null,
            closeRegistrationOffset: 24,
            description: null,
            esnCardDiscountedPrice: null,
            isPaid: false,
            key: 'organizer',
            openRegistrationOffset: 168,
            organizingRegistration: true,
            price: 0,
            refundFeesOnCancellation: null,
            registeredDescription: null,
            registrationMode: 'fcfs',
            roleIds: [],
            spots: 10,
            stripeTaxRateId: null,
            title: 'Organizer registration',
            transferDeadlineHoursBeforeStart: null,
          },
          {
            cancellationDeadlineHoursBeforeStart: null,
            closeRegistrationOffset: 24,
            description: null,
            esnCardDiscountedPrice: null,
            isPaid: false,
            key: 'participant',
            openRegistrationOffset: 168,
            organizingRegistration: false,
            price: 0,
            refundFeesOnCancellation: null,
            registeredDescription: null,
            registrationMode: 'fcfs',
            roleIds: [],
            spots: 20,
            stripeTaxRateId: null,
            title: 'Participant registration',
            transferDeadlineHoursBeforeStart: null,
          },
        ],
        simpleModeEnabled: true,
        title: 'Saved while the category is deleted',
      },
      {
        ...requestBase,
        rpc: TemplatesCreate.middleware(RpcRequestContextMiddleware),
      },
    ),
    context,
  );

const createEventFromTemplate = (
  context: RpcRequestContextShape,
  templateId: string,
  templateOptionId: string,
) =>
  outcomeOf(
    eventLifecycleHandlers['events.create'](
      {
        description: '<p>An event created from a saved template</p>',
        end: '2099-07-10T14:00:00.000Z',
        icon,
        registrationOptions: [
          {
            cancellationDeadlineHoursBeforeStart: null,
            closeRegistrationTime: '2099-07-10T11:00:00.000Z',
            description: null,
            esnCardDiscountedPrice: null,
            isPaid: false,
            openRegistrationTime: '2099-07-01T12:00:00.000Z',
            organizingRegistration: false,
            price: 0,
            refundFeesOnCancellation: null,
            registeredDescription: null,
            registrationMode: 'fcfs',
            roleIds: [],
            sourceTemplateRegistrationOptionId: templateOptionId,
            spots: 10,
            stripeTaxRateId: null,
            title: 'Participant',
            transferDeadlineHoursBeforeStart: null,
          },
        ],
        start: '2099-07-10T12:00:00.000Z',
        templateId,
        title: 'Created while the template is deleted',
      },
      {
        ...requestBase,
        rpc: EventsCreate.middleware(RpcRequestContextMiddleware),
      },
    ),
    context,
  );

const readTemplateState = async (
  database: TestDatabase,
  templateId: string,
) => ({
  addons: await database.query.templateEventAddons.findMany({
    where: { templateId },
  }),
  discounts: await database.query.templateRegistrationOptionDiscounts.findMany({
    where: { templateId },
  }),
  mappings: await database.query.addonToTemplateRegistrationOptions.findMany({
    where: { templateId },
  }),
  options: await database.query.templateRegistrationOptions.findMany({
    where: { templateId },
  }),
  questions: await database.query.templateRegistrationQuestions.findMany({
    where: { templateId },
  }),
  template: await database.query.eventTemplates.findFirst({
    where: { id: templateId },
  }),
});

const waitFor = async (
  predicate: () => Promise<boolean>,
  message: string,
  timeoutMs = 10_000,
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message);
};

/** Waits until a statement containing the fragment is waiting for a lock. */
const waitForBlockedStatement = (pool: Pool, fragment: string) =>
  waitFor(async () => {
    const blocked = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query ILIKE $1
      `,
      [`%${fragment}%`],
    );
    return Number(blocked.rows[0]?.count ?? 0) >= 1;
  }, `Timed out waiting for a blocked statement containing ${fragment}`);

const holdLock = async (
  pool: Pool,
  statement: string,
  parameters: string[],
) => {
  const client: PoolClient = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    await client.query(statement, parameters);
  } catch (error) {
    if (open) await client.query('ROLLBACK');
    client.release();
    throw error;
  }
  return {
    release: async () => {
      try {
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    },
  };
};

describe('template and category deletion against PostgreSQL', () => {
  let database: TestDatabase;
  let pool: Pool;
  const fixtures: Fixture[] = [];

  const newFixture = async () => {
    const fixture = await insertFixture(database);
    fixtures.push(fixture);
    return fixture;
  };

  beforeAll(() => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });
  });

  afterEach(async () => {
    for (const fixture of fixtures.toReversed()) {
      await cleanFixture(database, fixture);
    }
    fixtures.length = 0;
  });

  afterAll(async () => {
    await pool.end();
  });

  it('deletes an unused template with its options, questions, discounts and add-ons', async () => {
    const fixture = await newFixture();
    const before = await readTemplateState(database, fixture.unusedTemplateId);
    expect(before.options).toHaveLength(1);
    expect(before.questions).toHaveLength(1);
    expect(before.discounts).toHaveLength(1);
    expect(before.addons).toHaveLength(1);
    expect(before.mappings).toHaveLength(1);

    const outcome = await deleteTemplate(
      requestContext(fixture, ['templates:delete']),
      fixture.unusedTemplateId,
    );

    expect(outcome).toEqual({ status: 'success' });
    expect(await readTemplateState(database, fixture.unusedTemplateId)).toEqual(
      {
        addons: [],
        discounts: [],
        mappings: [],
        options: [],
        questions: [],
        template: undefined,
      },
    );
    // Other templates and the category stay.
    const usedTemplate = await readTemplateState(database, fixture.templateId);
    expect(usedTemplate.template).toBeDefined();
    expect(
      await database.query.eventTemplateCategories.findFirst({
        where: { id: fixture.categoryId },
      }),
    ).toBeDefined();
  }, 30_000);

  it('refuses to delete a template that events were created from', async () => {
    const fixture = await newFixture();
    const before = await readTemplateState(database, fixture.templateId);

    const outcome = await deleteTemplate(
      requestContext(fixture, ['templates:delete']),
      fixture.templateId,
    );

    expect(outcome).toMatchObject({
      error: {
        _tag: 'RpcBadRequestError',
        message:
          "This template can't be deleted because events were created from it.",
        reason: 'templateInUse',
      },
      status: 'failure',
    });
    expect(await readTemplateState(database, fixture.templateId)).toEqual(
      before,
    );
    expect(
      await database.query.eventInstances.findFirst({
        where: { id: fixture.eventId },
      }),
    ).toBeDefined();
  }, 30_000);

  it('reports a template of another organization as not found and keeps it', async () => {
    const own = await newFixture();
    const other = await newFixture();

    const outcome = await deleteTemplate(
      requestContext(own, ['templates:delete']),
      other.unusedTemplateId,
    );

    expect(outcome).toMatchObject({
      error: { _tag: 'RpcBadRequestError', reason: 'templateNotFound' },
      status: 'failure',
    });
    const otherTemplate = await readTemplateState(
      database,
      other.unusedTemplateId,
    );
    expect(otherTemplate.template).toBeDefined();
  }, 30_000);

  it('refuses to delete a category that still has templates', async () => {
    const fixture = await newFixture();

    const outcome = await deleteCategory(
      requestContext(fixture, ['templates:manageCategories']),
      fixture.categoryId,
    );

    expect(outcome).toMatchObject({
      error: {
        _tag: 'RpcBadRequestError',
        message:
          "This category can't be deleted because it still contains templates. Move or delete them first.",
        reason: 'templateCategoryInUse',
      },
      status: 'failure',
    });
    expect(
      await database.query.eventTemplateCategories.findFirst({
        where: { id: fixture.categoryId },
      }),
    ).toBeDefined();
  }, 30_000);

  it('deletes an empty category', async () => {
    const fixture = await newFixture();

    const outcome = await deleteCategory(
      requestContext(fixture, ['templates:manageCategories']),
      fixture.emptyCategoryId,
    );

    expect(outcome).toEqual({ status: 'success' });
    expect(
      await database.query.eventTemplateCategories.findFirst({
        where: { id: fixture.emptyCategoryId },
      }),
    ).toBeUndefined();
    expect(
      await database.query.eventTemplateCategories.findFirst({
        where: { id: fixture.categoryId },
      }),
    ).toBeDefined();
  }, 30_000);

  it('reports a category of another organization as not found and keeps it', async () => {
    const own = await newFixture();
    const other = await newFixture();

    const outcome = await deleteCategory(
      requestContext(own, ['templates:manageCategories']),
      other.emptyCategoryId,
    );

    expect(outcome).toMatchObject({
      error: { _tag: 'TemplateCategoryNotFoundError' },
      status: 'failure',
    });
    expect(
      await database.query.eventTemplateCategories.findFirst({
        where: { id: other.emptyCategoryId },
      }),
    ).toBeDefined();
  }, 30_000);

  it('gives a template save the usual "category not found" error when its category is deleted at the same time', async () => {
    const fixture = await newFixture();
    // Hold the category row so the deletion stops right after it took the
    // tenant lock that template saves also take.
    const categoryLock = await holdLock(
      pool,
      'SELECT id FROM event_template_categories WHERE id = $1 FOR UPDATE',
      [fixture.emptyCategoryId],
    );
    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      await categoryLock.release();
    };
    try {
      const context = requestContext(fixture, [
        'templates:create',
        'templates:manageCategories',
      ]);
      const deletion = deleteCategory(context, fixture.emptyCategoryId);
      await waitForBlockedStatement(pool, 'event_template_categories');

      let saveSettled = false;
      const save = saveTemplateIn(context, fixture.emptyCategoryId).finally(
        () => {
          saveSettled = true;
        },
      );
      await waitForBlockedStatement(pool, 'pg_advisory_xact_lock');
      expect(saveSettled).toBe(false);

      await releaseOnce();
      expect(await deletion).toEqual({ status: 'success' });
      expect(await save).toMatchObject({
        error: {
          _tag: 'RpcBadRequestError',
          reason: 'templateCategoryNotFound',
        },
        status: 'failure',
      });
      expect(
        await database.query.eventTemplates.findMany({
          where: { categoryId: fixture.emptyCategoryId },
        }),
      ).toEqual([]);
    } finally {
      await releaseOnce();
    }
  }, 30_000);

  /** Makes the unused template valid for event creation (one free option). */
  const prepareTemplateForEventCreation = async (fixture: Fixture) => {
    await database
      .update(eventTemplates)
      .set({ simpleModeEnabled: false })
      .where(eq(eventTemplates.id, fixture.unusedTemplateId));
    const options = await database.query.templateRegistrationOptions.findMany({
      where: { templateId: fixture.unusedTemplateId },
    });
    const option = options[0];
    if (options.length !== 1 || !option) {
      throw new Error('Expected exactly one template option');
    }
    return option.id;
  };

  it('waits for an event creation that holds the template and then refuses because of it', async () => {
    const fixture = await newFixture();
    const optionId = await prepareTemplateForEventCreation(fixture);
    // Event creation shares the template row first and then inserts the event,
    // which needs a key-share lock on the creator. Hold the creator so the
    // creation stops after it took the template lock, before its insert.
    const creatorLock = await holdLock(
      pool,
      'SELECT id FROM users WHERE id = $1 FOR UPDATE',
      [fixture.userId],
    );
    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      await creatorLock.release();
    };
    try {
      const creation = createEventFromTemplate(
        requestContext(fixture, ['events:create', 'templates:delete']),
        fixture.unusedTemplateId,
        optionId,
      );
      await waitForBlockedStatement(pool, 'insert into "event_instances"');

      let deleteSettled = false;
      const deletion = deleteTemplate(
        requestContext(fixture, ['templates:delete']),
        fixture.unusedTemplateId,
      ).finally(() => {
        deleteSettled = true;
      });
      // The deletion waits for the template lock the creation still holds.
      await waitForBlockedStatement(pool, '"event_templates"');
      expect(deleteSettled).toBe(false);

      await releaseOnce();
      expect(await creation).toEqual({ status: 'success' });
      expect(await deletion).toMatchObject({
        error: { _tag: 'RpcBadRequestError', reason: 'templateInUse' },
        status: 'failure',
      });
      const events = await database.query.eventInstances.findMany({
        where: { templateId: fixture.unusedTemplateId },
      });
      expect(events).toHaveLength(1);
      const template = await readTemplateState(
        database,
        fixture.unusedTemplateId,
      );
      expect(template.template).toBeDefined();
      expect(template.options).toHaveLength(1);
    } finally {
      await releaseOnce();
    }
  }, 30_000);

  it('makes an event creation wait for a running template deletion and then report the template as missing', async () => {
    const fixture = await newFixture();
    const optionId = await prepareTemplateForEventCreation(fixture);
    // Hold the template option so the deletion stops after it locked the
    // template, at the statement that removes the options.
    const optionLock = await holdLock(
      pool,
      'SELECT id FROM template_registration_options WHERE id = $1 FOR UPDATE',
      [optionId],
    );
    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      await optionLock.release();
    };
    try {
      const deletion = deleteTemplate(
        requestContext(fixture, ['templates:delete']),
        fixture.unusedTemplateId,
      );
      await waitForBlockedStatement(
        pool,
        'delete from "template_registration_options"',
      );

      let creationSettled = false;
      const creation = createEventFromTemplate(
        requestContext(fixture, ['events:create']),
        fixture.unusedTemplateId,
        optionId,
      ).finally(() => {
        creationSettled = true;
      });
      // The creation waits to share the template the deletion has locked.
      await waitForBlockedStatement(pool, 'for share');
      expect(creationSettled).toBe(false);

      await releaseOnce();
      expect(await deletion).toEqual({ status: 'success' });
      expect(await creation).toMatchObject({
        error: { _tag: 'RpcBadRequestError', reason: 'templateNotFound' },
        status: 'failure',
      });
      expect(
        await database.query.eventInstances.findMany({
          where: { templateId: fixture.unusedTemplateId },
        }),
      ).toEqual([]);
    } finally {
      await releaseOnce();
    }
  }, 30_000);
});
