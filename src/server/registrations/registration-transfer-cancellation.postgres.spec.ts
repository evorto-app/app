import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '@shared/rpc-contracts/app-rpcs';
import { EventsCancelEventRegistration } from '@shared/rpc-contracts/app-rpcs/events.rpcs';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer, Schema } from 'effect';
import { Headers } from 'effect/http';
import { Rpc, RpcMessage } from 'effect/rpc';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import Stripe from 'stripe';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { seedPaidRegistrationTransferScenario } from '../../../tests/support/utils/paid-registration-transfer-scenario';
import { databaseLayer } from '../../db';
import { createId } from '../../db/create-id';
import { createNodePgPoolConfig } from '../../db/pg-connection-config';
import { relations } from '../../db/relations';
import * as schema from '../../db/schema';
import { Tenant } from '../../types/custom/tenant';
import {
  cancelRegistrationForTenant,
  eventRegistrationHandlers,
} from '../effect/rpc/handlers/events/events-registration.handlers';
import { RpcAccess } from '../effect/rpc/handlers/shared/rpc-access.service';
import {
  processRegistrationRefundClaim,
  reconcileRegistrationRefundWebhook,
} from '../payments/registration-refund';
import { StripeClient } from '../stripe-client';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

const stripeAccountId = 'acct_synthetic_transfer_cancellation';
const config = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: { DATABASE_TLS_REQUIRED: 'false', DATABASE_URL: databaseUrl },
  }),
);
const databaseTestLayer = databaseLayer.pipe(Layer.provide(config));

class MockRefundClient extends Stripe.HttpClient {
  readonly requests: Stripe.Refund[] = [];

  constructor(private readonly recipientChargeId: string) {
    super();
  }

  override getClientName() {
    return 'registration-transfer-cancellation-test';
  }

  override async makeRequest(
    ...[_host, _port, path, method, headers, body]: Parameters<
      Stripe.HttpClient['makeRequest']
    >
  ) {
    expect(method).toBe('POST');
    expect(path.split('?', 1)[0]).toBe('/v1/refunds');
    expect(
      Object.entries(headers).find(
        ([name]) => name.toLowerCase() === 'stripe-account',
      )?.[1],
    ).toBe(stripeAccountId);

    const params = new URLSearchParams(body);
    const charge = params.get('charge');
    const metadata = Object.fromEntries(
      [...params]
        .filter(([key]) => key.startsWith('metadata['))
        .map(([key, value]) => [key.slice('metadata['.length, -1), value]),
    );
    const refund: Stripe.Refund = {
      amount: Number(params.get('amount')),
      balance_transaction: null,
      charge,
      created: Math.floor(Date.now() / 1000),
      currency: 'eur',
      customer: null,
      customer_account: null,
      id: `re_mock_${createId()}`,
      metadata,
      object: 'refund',
      payment_intent: params.get('payment_intent'),
      payment_method: null,
      reason: null,
      receipt_number: null,
      source_transfer_reversal: null,
      status: charge === this.recipientChargeId ? 'succeeded' : 'pending',
      transfer_reversal: null,
    };
    this.requests.push(refund);
    return new MockRefundResponse(refund);
  }
}

class MockRefundResponse extends Stripe.HttpClientResponse {
  constructor(private readonly refund: Stripe.Refund) {
    super(200, { 'request-id': 'req_mock_refund' });
  }

  override getRawResponse() {
    return { headers: {}, requestId: 'req_mock_refund', statusCode: 200 };
  }

  override async toJSON() {
    return this.refund;
  }

  override toStream(): never {
    throw new Error('Unexpected streaming Stripe response');
  }
}

const connect = () => {
  const pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
  return { database: drizzle({ client: pool, relations }), pool };
};
let connection: ReturnType<typeof connect>;

beforeAll(() => {
  connection = connect();
});

afterAll(async () => {
  await connection.pool.end();
});

const seedTenant = async () => {
  const { database } = connection;
  const tenantId = createId();
  const categoryId = createId();
  const templateId = createId();
  const sourceId = createId();
  const recipientId = createId();
  const organizerId = createId();
  const userIds = [sourceId, recipientId, organizerId];
  const icon = { iconColor: 0, iconName: 'circle' };
  const tenant = await database.transaction(async (tx) => {
    await tx.insert(schema.tenants).values({
      currency: 'EUR',
      domain: `${tenantId}.example.test`,
      id: tenantId,
      name: 'Synthetic transfer cancellation',
      stripeAccountId,
    });
    await tx.insert(schema.users).values(
      userIds.map((id) => ({
        auth0Id: `auth0|${id}`,
        communicationEmail: `${id}@example.test`,
        email: `${id}@example.test`,
        firstName: 'Synthetic',
        id,
        lastName: 'Attendee',
      })),
    );
    await tx
      .insert(schema.usersToTenants)
      .values(userIds.map((userId) => ({ tenantId, userId })));
    await tx.insert(schema.eventTemplateCategories).values({
      icon,
      id: categoryId,
      tenantId,
      title: 'Transfer cancellation',
    });
    await tx.insert(schema.eventTemplates).values({
      categoryId,
      description: 'Synthetic test event',
      icon,
      id: templateId,
      tenantId,
      title: 'Transfer cancellation',
    });
    await tx.insert(schema.tenantStripeTaxRates).values({
      inclusive: true,
      percentage: '0',
      stripeAccountId,
      stripeTaxRateId: 'txr_synthetic',
      tenantId,
    });
    return Schema.decodeUnknownSync(Tenant)(
      await tx.query.tenants.findFirst({ where: { id: tenantId } }),
    );
  });
  return {
    async cleanup() {
      await database.transaction(async (tx) => {
        await tx
          .delete(schema.emailOutbox)
          .where(eq(schema.emailOutbox.tenantId, tenantId));
        await tx
          .delete(schema.tenantStripeTaxRates)
          .where(eq(schema.tenantStripeTaxRates.tenantId, tenantId));
        await tx
          .delete(schema.eventTemplates)
          .where(eq(schema.eventTemplates.id, templateId));
        await tx
          .delete(schema.eventTemplateCategories)
          .where(eq(schema.eventTemplateCategories.id, categoryId));
        await tx
          .delete(schema.usersToTenants)
          .where(eq(schema.usersToTenants.tenantId, tenantId));
        await tx.delete(schema.users).where(inArray(schema.users.id, userIds));
        await tx.delete(schema.tenants).where(eq(schema.tenants.id, tenantId));
      });
    },
    organizerId,
    recipientId,
    sourceId,
    templateId,
    tenant,
  };
};

it.each([
  ['succeeded', 'completed'],
  ['failed', 'refund_failed'],
] as const)(
  'refunds the new owner exactly once when the previous owner refund later moves to %s',
  async (lateStatus, expectedTransferStatus) => {
    const { database } = connection;
    const fixture = await seedTenant();
    const { organizerId, recipientId, sourceId, templateId, tenant } = fixture;
    let cleanupScenario: (() => Promise<void>) | undefined;
    try {
      const scenario = await seedPaidRegistrationTransferScenario({
        database,
        recipient: { email: `${recipientId}@example.test`, id: recipientId },
        registerDatabaseCleanup: (cleanup) => {
          cleanupScenario = cleanup;
        },
        source: { id: sourceId },
        sourceCheckedIn: false,
        templateId,
        tenant,
        title: 'Cancel a transferred ticket',
      });
      expect(await scenario.completeCheckout()).toBe('finalized');

      const httpClient = new MockRefundClient(scenario.recipientChargeId);
      const stripe = new Stripe('sk_test_synthetic_transfer_cancellation', {
        httpClient,
        maxNetworkRetries: 0,
        telemetry: false,
      });
      const layer = Layer.merge(
        databaseTestLayer,
        Layer.succeed(StripeClient, stripe),
      );

      const readRefunds = () =>
        database
          .select()
          .from(schema.transactions)
          .where(
            and(
              eq(schema.transactions.tenantId, tenant.id),
              eq(schema.transactions.type, 'refund'),
            ),
          )
          .orderBy(asc(schema.transactions.id));
      const readPlan = () =>
        database
          .select()
          .from(schema.registrationTransferRefundPlanItems)
          .where(
            eq(
              schema.registrationTransferRefundPlanItems.transferId,
              scenario.transferId,
            ),
          )
          .orderBy(asc(schema.registrationTransferRefundPlanItems.id));
      const readTransfer = () =>
        database.query.registrationTransfers.findFirst({
          where: { id: scenario.transferId, tenantId: tenant.id },
        });
      const readRegistration = () =>
        database.query.eventRegistrations.findFirst({
          where: { id: scenario.sourceRegistrationId, tenantId: tenant.id },
        });

      const registrationBeforeCancellation = await readRegistration();
      expect(registrationBeforeCancellation).toMatchObject({
        status: 'CONFIRMED',
        userId: recipientId,
      });
      const previousPlan = await readPlan();
      expect(previousPlan).toHaveLength(2);
      for (const { refundTransactionId } of previousPlan) {
        assert.ok(
          refundTransactionId,
          'Expected a claim for each prior-owner payment',
        );
        await Effect.runPromise(
          processRegistrationRefundClaim(refundTransactionId).pipe(
            Effect.provide(layer),
          ),
        );
      }
      const previousOwnerRequests = [...httpClient.requests];
      expect(previousOwnerRequests).toHaveLength(2);
      const refundsBeforeCancellation = await readRefunds();
      for (const {
        refundAmountDue,
        refundTransactionId,
        sourceTransactionId,
      } of previousPlan) {
        expect(
          refundsBeforeCancellation.find(
            ({ id }) => id === refundTransactionId,
          ),
        ).toMatchObject({
          amount: -refundAmountDue,
          sourceTransactionId,
          stripeRefundStatus: 'pending',
          targetUserId: sourceId,
        });
      }
      const transferBeforeCancellation = await readTransfer();
      expect(transferBeforeCancellation).toMatchObject({
        status: 'refund_pending',
      });

      const organizerPermissions = [
        'events:organizeAll',
        'events:cancelRegistrations',
      ] as const;
      const organizerContext = {
        authData: { sub: `auth0|${organizerId}` },
        authenticated: true,
        permissions: organizerPermissions,
        tenant,
        user: {
          auth0Id: `auth0|${organizerId}`,
          communicationEmail: `${organizerId}@example.test`,
          email: `${organizerId}@example.test`,
          firstName: 'Synthetic',
          homeTenantId: undefined,
          homeTenantName: undefined,
          iban: undefined,
          id: organizerId,
          lastName: 'Organizer',
          paypalEmail: undefined,
          permissions: organizerPermissions,
          roleIds: [],
        },
        userAssigned: true,
      } satisfies RpcRequestContextShape;
      const staleConfirmation = await Effect.runPromise(
        eventRegistrationHandlers['events.cancelEventRegistration'](
          {
            eventId: scenario.eventId,
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            expectedUserId: sourceId,
            registrationId: scenario.sourceRegistrationId,
          },
          {
            client: new Rpc.ServerClient(1),
            headers: Headers.empty,
            requestId: RpcMessage.RequestId(1),
            rpc: EventsCancelEventRegistration.middleware(
              RpcRequestContextMiddleware,
            ),
          },
        ).pipe(
          Effect.flip,
          Effect.provideService(RpcRequestContext, organizerContext),
          Effect.provide(RpcAccess.Default),
          Effect.provide(layer),
        ),
      );
      expect(staleConfirmation).toMatchObject({
        _tag: 'EventRegistrationNotFoundError',
      });
      expect(await readRegistration()).toEqual(registrationBeforeCancellation);
      expect(await readRefunds()).toEqual(refundsBeforeCancellation);
      expect(await readPlan()).toEqual(previousPlan);
      expect(await readTransfer()).toEqual(transferBeforeCancellation);
      expect(httpClient.requests).toEqual(previousOwnerRequests);

      await Effect.runPromise(
        cancelRegistrationForTenant({
          cancelledBy: 'participant',
          enforceParticipantDeadline: true,
          executiveUserId: recipientId,
          expectedPaymentPending: false,
          expectedStatus: 'CONFIRMED',
          expectedUserId: recipientId,
          registrationId: scenario.sourceRegistrationId,
          targetTenant: tenant,
        }).pipe(Effect.provide(layer)),
      );

      const previousRefundIds = new Set(
        refundsBeforeCancellation.map(({ id }) => id),
      );
      const refundsAfterCancellation = await readRefunds();
      const newOwnerRefunds = refundsAfterCancellation.filter(
        ({ id }) => !previousRefundIds.has(id),
      );
      expect(newOwnerRefunds).toMatchObject([
        {
          amount: -4850,
          sourceTransactionId: scenario.recipientTransactionId,
          stripeRefundStatus: 'succeeded',
          targetUserId: recipientId,
        },
      ]);
      expect(
        httpClient.requests.slice(previousOwnerRequests.length),
      ).toMatchObject([
        {
          amount: 4850,
          charge: scenario.recipientChargeId,
          currency: 'eur',
        },
      ]);
      expect(
        refundsAfterCancellation.filter(({ id }) => previousRefundIds.has(id)),
      ).toEqual(refundsBeforeCancellation);
      expect(await readPlan()).toEqual(previousPlan);
      expect(await readTransfer()).toEqual(transferBeforeCancellation);
      const cancelled = await readRegistration();
      expect(cancelled).toMatchObject({
        status: 'CANCELLED',
        userId: recipientId,
      });

      const [firstRefund, secondRefund] = previousOwnerRequests;
      assert.ok(firstRefund && secondRefund);
      const applyLateRefund = async (refund: Stripe.Refund) => {
        expect(
          await Effect.runPromise(
            reconcileRegistrationRefundWebhook(
              { ...refund, status: lateStatus },
              stripeAccountId,
            ).pipe(Effect.provide(layer)),
          ),
        ).toEqual({ status: 'reconciled' });
      };

      await applyLateRefund(firstRefund);
      if (lateStatus === 'succeeded') {
        expect(await readTransfer()).toMatchObject({
          status: 'refund_pending',
        });
        await applyLateRefund(secondRefund);
      }
      expect(await readTransfer()).toMatchObject({
        status: expectedTransferStatus,
      });
      const refundsAfterReconciliation = await readRefunds();
      expect(
        refundsAfterReconciliation.find(
          ({ stripeRefundId }) => stripeRefundId === firstRefund.id,
        ),
      ).toMatchObject({
        stripeRefundStatus: lateStatus,
        targetUserId: sourceId,
      });
      expect(
        refundsAfterReconciliation.find(
          ({ stripeRefundId }) => stripeRefundId === secondRefund.id,
        ),
      ).toMatchObject({
        stripeRefundStatus:
          lateStatus === 'succeeded' ? 'succeeded' : 'pending',
        targetUserId: sourceId,
      });
      expect(
        refundsAfterReconciliation.filter(
          ({ id }) => !previousRefundIds.has(id),
        ),
      ).toEqual(newOwnerRefunds);
      expect(await readPlan()).toEqual(previousPlan);
      expect(await readRegistration()).toEqual(cancelled);
      expect(httpClient.requests).toHaveLength(
        previousOwnerRequests.length + 1,
      );
    } finally {
      await cleanupScenario?.();
      await fixture.cleanup();
    }
  },
);
