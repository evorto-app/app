import type * as SqlConnection from 'effect/sql/SqlConnection';

import { describe, expect, it } from '@effect/vitest';
import { getTableName } from 'drizzle-orm';
import {
  Cause,
  Config,
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  References,
  Schema,
} from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcGroup, RpcMessage } from 'effect/rpc';
import Stripe from 'stripe';
import { vi } from 'vitest';

import type { Tenant } from '../../../../../types/custom/tenant';
import type { User } from '../../../../../types/custom/user';
import type * as AddonFulfillmentService from '../../../../registrations/addon-fulfillment.service';

import { Database } from '../../../../../db';
import {
  addonToEventRegistrationOptions,
  emailOutbox,
  eventAddons,
  eventInstances,
  eventRegistrationAddonFulfillmentAllocations,
  eventRegistrationAddonFulfillmentEvents,
  eventRegistrationAddonPurchaseLots,
  eventRegistrationAddonPurchaseOrders,
  eventRegistrationAddonPurchases,
  eventRegistrationCheckIns,
  eventRegistrationOptions,
  eventRegistrations,
  registrationAcquisitionComponents,
  registrationAcquisitionPayments,
  registrationAcquisitionRefundAllocations,
  registrationAcquisitions,
  RegistrationCheckoutSnapshotSchema,
  registrationTransferRefundPlanItems,
  registrationTransfers,
  rolesToTenantUsers,
  tenants,
  tenantStripeTaxRates,
  transactions,
  users,
  usersToTenants,
} from '../../../../../db/schema';
import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  AppRpcs,
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { formatConfigError } from '../../../../config/config-error';
import { getRegistrationAddonFulfillment } from '../../../../registrations/addon-fulfillment.service';
import { RegistrationAcquisitionWriteError } from '../../../../registrations/registration-acquisition-write';
import { RegistrationTransferMutationConflict } from '../../../../registrations/registration-transfer-mutation-guard';
import { StripeClient } from '../../../../stripe-client';
import { createRegistrationDatabaseTestLayer } from '../../../../testing/registration-database';
import { RpcAccess } from '../shared/rpc-access.service';
import { EventRegistrationService } from './event-registration.service';
import {
  cancelRegistrationForTenant,
  eventRegistrationHandlers,
  hasReachedRegistrationCancellationDeadline,
  mapRegistrationAcquisitionGuardError,
  mapRegistrationMutationInternalError,
  mapRegistrationTransferGuardError,
  registrationAddonPurchaseAvailability,
  registrationCancellationAvailability,
  registrationCancellationStripeRefundTerms,
  registrationTransferBlockedReason,
  resolveCancellationDeadlineHoursBeforeStart,
  resolveRefundFeesOnCancellation,
  withoutRegistrationInternalErrorCause,
} from './events-registration.handlers';
import {
  EventCheckInUnavailableError,
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
} from './events.errors';

// Only `events.scanTicket` tests script this read; every other test runs the
// real implementation.
vi.mock(
  '../../../../registrations/addon-fulfillment.service',
  async (importOriginal) => {
    const actual = await importOriginal<typeof AddonFulfillmentService>();
    return {
      ...actual,
      getRegistrationAddonFulfillment: vi.fn(
        actual.getRegistrationAddonFulfillment,
      ),
    };
  },
);

const checkoutSessionResponse = ({
  id,
  status = 'open',
  url = null,
}: {
  id: string;
  status?: Stripe.Checkout.Session['status'];
  url?: Stripe.Checkout.Session['url'];
}): Stripe.Response<Stripe.Checkout.Session> => ({
  adaptive_pricing: null,
  after_expiration: null,
  allow_promotion_codes: null,
  amount_subtotal: null,
  amount_total: null,
  automatic_tax: {
    enabled: false,
    liability: null,
    provider: null,
    status: null,
  },
  billing_address_collection: null,
  cancel_url: null,
  client_reference_id: null,
  client_secret: null,
  collected_information: null,
  consent: null,
  consent_collection: null,
  created: 1_900_000_000,
  currency: 'eur',
  currency_conversion: null,
  custom_fields: [],
  custom_text: {
    after_submit: null,
    shipping_address: null,
    submit: null,
    terms_of_service_acceptance: null,
  },
  customer: null,
  customer_account: null,
  customer_creation: null,
  customer_details: null,
  customer_email: null,
  discounts: null,
  expires_at: 1_900_000_000,
  id,
  integration_identifier: null,
  invoice: null,
  invoice_creation: null,
  lastResponse: {
    headers: {},
    requestId: `req_${id}`,
    statusCode: 200,
  },
  livemode: false,
  locale: null,
  managed_payments: null,
  metadata: null,
  mode: 'payment',
  object: 'checkout.session',
  origin_context: null,
  payment_intent: null,
  payment_link: null,
  payment_method_collection: null,
  payment_method_configuration_details: null,
  payment_method_options: null,
  payment_method_types: ['card'],
  payment_status: 'unpaid',
  permissions: null,
  recovered_from: null,
  saved_payment_method_options: null,
  setup_intent: null,
  shipping_address_collection: null,
  shipping_cost: null,
  shipping_options: [],
  status,
  submit_type: null,
  subscription: null,
  success_url: null,
  total_details: null,
  ui_mode: 'hosted_page',
  url,
  wallet_options: null,
});

class UnusedStripeHttpClient extends Stripe.HttpClient {
  override getClientName() {
    return 'evorto-registration-handler-test';
  }

  override makeRequest() {
    return Promise.reject(new Error('Unexpected unmocked Stripe test request'));
  }
}

const createStripeClientDouble = ({
  createCheckoutSession = vi.fn(() =>
    Promise.reject(new Error('Unexpected Stripe Checkout create request')),
  ),
  expireCheckoutSession = vi.fn((sessionId: string) =>
    Promise.resolve(
      checkoutSessionResponse({ id: sessionId, status: 'expired' }),
    ),
  ),
  retrieveCheckoutSession = vi.fn((sessionId: string) =>
    Promise.resolve(checkoutSessionResponse({ id: sessionId })),
  ),
}: {
  createCheckoutSession?: Stripe['checkout']['sessions']['create'];
  expireCheckoutSession?: Stripe['checkout']['sessions']['expire'];
  retrieveCheckoutSession?: Stripe['checkout']['sessions']['retrieve'];
} = {}): Stripe => {
  const stripe = new Stripe('sk_test_handlers', {
    httpClient: new UnusedStripeHttpClient(),
    maxNetworkRetries: 0,
  });
  vi.spyOn(stripe.checkout.sessions, 'create').mockImplementation(
    createCheckoutSession,
  );
  vi.spyOn(stripe.checkout.sessions, 'expire').mockImplementation(
    expireCheckoutSession,
  );
  vi.spyOn(stripe.checkout.sessions, 'retrieve').mockImplementation(
    retrieveCheckoutSession,
  );
  vi.spyOn(stripe.refunds, 'create').mockRejectedValue(
    new Error('Unexpected Stripe refund create request'),
  );
  return stripe;
};

const requestContextRpcs = AppRpcs.middleware(RpcRequestContextMiddleware);

const handlerOptions = <
  Tag extends RpcGroup.Rpcs<typeof requestContextRpcs>['_tag'],
>(
  tag: Tag,
  headers = Headers.empty,
) => {
  const rpc = [...requestContextRpcs.requests.values()].find(
    (
      request,
    ): request is Extract<
      RpcGroup.Rpcs<typeof requestContextRpcs>,
      { readonly _tag: Tag }
    > => request._tag === tag,
  );
  if (!rpc) throw new Error(`Missing test RPC ${tag}`);
  return {
    client: new Rpc.ServerClient(1),
    headers,
    requestId: RpcMessage.RequestId(1),
    rpc,
  };
};

const registrationConfigProviderLayer = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      BASE_URL: 'https://deployment.example',
      NODE_ENV: 'production',
    },
  }),
);

const tenant: Tenant = {
  cancellationDeadlineHoursBeforeStart: 0,
  currency: 'EUR' as const,
  defaultLocation: undefined,
  discountProviders: {
    esnCard: {
      config: {},
      status: 'disabled' as const,
    },
  },
  domain: 'tenant.example.com',
  emailSenderEmail: 'board@tenant.example.com',
  emailSenderName: 'Tenant Board',
  id: 'tenant-1',
  maxActiveRegistrationsPerUser: 0,
  name: 'Tenant',
  receiptSettings: {
    allowOther: false,
    receiptCountries: ['NL'],
  },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto' as const,
  timezone: 'Europe/Amsterdam',
  transferDeadlineHoursBeforeStart: 0,
};

const createUser = ({
  id = 'scanner-1',
  permissions = [],
}: {
  id?: string;
  permissions?: readonly Permission[];
} = {}): User => ({
  auth0Id: `auth0|${id}`,
  communicationEmail: `${id}.contact@example.com`,
  email: `${id}@example.com`,
  firstName: 'Scan',
  homeTenantId: tenant.id,
  homeTenantName: tenant.name,
  iban: undefined,
  id,
  lastName: 'User',
  paypalEmail: undefined,
  permissions,
  roleIds: [],
});

interface HandlerContextOptions {
  authenticated?: boolean;
  nowIso?: string;
  stripe?: Stripe;
  tenant?: Tenant;
  user?: ReturnType<typeof createUser>;
}

const createSqlContextLayer = <E>({
  authenticated = true,
  databaseLayer,
  nowIso,
  stripe = createStripeClientDouble(),
  tenant: currentTenant = tenant,
  user = createUser(),
}: HandlerContextOptions & { databaseLayer: Layer.Layer<Database, E> }) => {
  const requestContext = {
    authData: {},
    authenticated,
    permissions: user.permissions,
    tenant: currentTenant,
    user,
    userAssigned: true,
  } satisfies RpcRequestContextShape;

  return Layer.mergeAll(
    RpcAccess.Default,
    Layer.succeed(RpcRequestContext, requestContext),
    databaseLayer,
    Layer.succeed(StripeClient, stripe),
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          APP_ENVIRONMENT: 'local',
          BASE_URL: 'https://app.example',
          NODE_ENV: 'production',
          ...(nowIso && { E2E_NOW_ISO: nowIso }),
        },
      }),
    ),
  );
};

type ScannedRegistrationRead = Pick<
  typeof eventRegistrations.$inferSelect,
  | 'appliedDiscountedPrice'
  | 'appliedDiscountType'
  | 'basePriceAtRegistration'
  | 'checkedInGuestCount'
  | 'checkInTime'
  | 'discountAmount'
  | 'eventId'
  | 'guestCount'
  | 'status'
  | 'userId'
> & {
  readonly event: Pick<
    typeof eventInstances.$inferSelect,
    'end' | 'start' | 'title'
  >;
  readonly registrationOption: Pick<
    typeof eventRegistrationOptions.$inferSelect,
    'title'
  >;
  readonly transactions: readonly Pick<
    typeof transactions.$inferSelect,
    'status' | 'type'
  >[];
  readonly user: Pick<typeof users.$inferSelect, 'firstName' | 'lastName'>;
};

const scannedRegistrationValues = (registration: ScannedRegistrationRead) => [
  registration.appliedDiscountedPrice,
  registration.appliedDiscountType,
  registration.basePriceAtRegistration,
  registration.checkedInGuestCount,
  registration.checkInTime ?? null,
  registration.discountAmount,
  registration.eventId,
  registration.guestCount,
  registration.status,
  registration.userId,
  {
    ...registration.event,
    end: registration.event.end?.toISOString().replace('Z', '') ?? null,
    start: registration.event.start.toISOString().replace('Z', ''),
  },
  { ...registration.registrationOption },
  registration.transactions.map((transaction) => ({ ...transaction })),
  { ...registration.user },
];

const createScanReadDatabaseLayer = ({
  organizerRegistration = false,
  registration,
}: {
  readonly organizerRegistration?: boolean;
  readonly registration: null | ScannedRegistrationRead;
}) =>
  createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        expect(statement).toContain(
          ` from "${getTableName(eventRegistrations)}"`,
        );
        expect(statement).not.toContain(' for update');
        if (statement.includes('"checked_in_guest_count"')) {
          expect(parameters).toEqual([
            1,
            1,
            'registration',
            1,
            'registration-1',
            'tenant-1',
            1,
          ]);
          if (registration === null) return [];
          return [scannedRegistrationValues(registration)];
        }
        if (statement.includes('"organizingRegistration"')) {
          expect(parameters).toEqual([
            1,
            'event-1',
            'CONFIRMED',
            'tenant-1',
            'scanner-1',
          ]);
          return organizerRegistration
            ? [['organizer-registration-1', { organizingRegistration: true }]]
            : [];
        }
        throw new Error('Unexpected registration scan fixture SQL statement');
      }),
  });

type CheckInDatabaseStep =
  | {
      readonly excludedSourceTransferStatus?:
        'refund_failed' | 'refund_pending';
      readonly operation: 'lockBlockingTransfer';
      readonly row?: CheckInTransferRow;
    }
  | {
      readonly guestIncrement: number;
      readonly operation: 'writeRegistrationCheckIn';
      /** Guest-only check-in: the first check-in time is left untouched. */
      readonly preservesCheckInTime?: boolean;
      readonly row: Pick<
        typeof eventRegistrations.$inferSelect,
        'checkedInGuestCount' | 'checkInTime' | 'id'
      >;
    }
  | { readonly operation: 'BEGIN' | 'COMMIT' | 'ROLLBACK' }
  | { readonly operation: 'failRegistrationScan' }
  | {
      readonly operation: 'incrementOptionCheckIns';
      readonly spotIncrement: number;
    }
  | {
      readonly operation: 'insertCheckInOperation';
    }
  | { readonly operation: 'lockEvent'; readonly row: CheckInEventRow }
  | {
      readonly operation: 'lockRegistration' | 'readRegistration';
      readonly row: CheckInRegistrationRow;
    }
  | {
      readonly operation: 'readCheckInOperation';
      readonly row?: CheckInOperationRow;
    }
  | { readonly operation: 'readGuestArrivals' }
  | {
      readonly operation: 'readOrganizerRegistration';
      /** Whether the user organizes this event; defaults to true. */
      readonly organizer?: boolean;
    }
  | {
      readonly operation: 'readRegistrationScan';
      readonly row: ScannedRegistrationRead;
    };

type CheckInEventRow = Pick<
  typeof eventInstances.$inferSelect,
  'end' | 'start'
>;

type CheckInOperationRow = Pick<
  typeof eventRegistrationCheckIns.$inferSelect,
  | 'actorUserId'
  | 'attendeeCheckedIn'
  | 'checkInTime'
  | 'expectedAttendeeCheckedIn'
  | 'expectedCheckedInGuestCount'
  | 'guestCheckInCount'
>;

type CheckInRegistrationRow = Pick<
  typeof eventRegistrations.$inferSelect,
  | 'checkedInGuestCount'
  | 'checkInTime'
  | 'eventId'
  | 'guestCount'
  | 'id'
  | 'registrationOptionId'
  | 'status'
  | 'userId'
>;

type CheckInTransferRow = Pick<
  typeof registrationTransfers.$inferSelect,
  'expiresAt' | 'id' | 'status'
>;

const checkInNowIso = '2026-09-15T12:00:00.000Z';

const checkInRegistration: CheckInRegistrationRow = {
  checkedInGuestCount: 0,
  checkInTime: null,
  eventId: 'event-1',
  guestCount: 0,
  id: 'registration-1',
  registrationOptionId: 'option-1',
  status: 'CONFIRMED',
  userId: 'attendee-1',
};

const checkInEvent: CheckInEventRow = {
  end: new Date('2026-09-15T14:00:00.000Z'),
  start: new Date('2026-09-15T12:30:00.000Z'),
};

const checkInTimestampValue = (value: Date | null) => value;

const checkInRegistrationValues = (row: CheckInRegistrationRow) => [
  row.checkedInGuestCount,
  checkInTimestampValue(row.checkInTime),
  row.eventId,
  row.guestCount,
  row.id,
  row.registrationOptionId,
  row.status,
  row.userId,
];

// These are the concrete queries used by the check-in handler. Drizzle owns
// query construction and decoding; this fixture only supplies SQL row values.
const checkInStatements = {
  incrementOptionCheckIns:
    'update "event_registration_options" set "checkedInSpots" = "event_registration_options"."checkedInSpots" + $1, "updatedAt" = $2 where (("event_registration_options"."id" = $3) and ("event_registration_options"."eventId" = $4)) returning "id"',
  lockBlockingTransfer:
    'select "expires_at", "id", "status" from "registration_transfers" where (("registration_transfers"."tenantId" = $1) and ("registration_transfers"."source_registration_id" = $2) and ("registration_transfers"."status" in ($3, $4))) for update',
  lockEvent:
    'select "end", "start" from "event_instances" where (("event_instances"."id" = $1) and ("event_instances"."tenantId" = $2)) for share',
  lockRegistration:
    'select "checked_in_guest_count", "checkInTime", "eventId", "guest_count", "id", "registrationOptionId", "status", "userId" from "event_registrations" where (("event_registrations"."id" = $1) and ("event_registrations"."tenantId" = $2)) for update',
  readOrganizerRegistration:
    'select "d0"."id" as "id", "registrationOption"."r" as "registrationOption" from "event_registrations" as "d0" left join lateral(select row_to_json("t".*) "r" from (select "d1"."organizingRegistration" as "organizingRegistration" from "event_registration_options" as "d1" where "d0"."registrationOptionId" = "d1"."id" limit $1) as "t") as "registrationOption" on true where (("d0"."eventId" = $2) and ("d0"."status" = $3) and ("d0"."tenantId" = $4) and ("d0"."userId" = $5))',
  readRegistration:
    'select "d0"."checked_in_guest_count" as "checkedInGuestCount", "d0"."checkInTime" as "checkInTime", "d0"."eventId" as "eventId", "d0"."guest_count" as "guestCount", "d0"."id" as "id", "d0"."registrationOptionId" as "registrationOptionId", "d0"."status" as "status", "d0"."userId" as "userId" from "event_registrations" as "d0" where (("d0"."id" = $1) and ("d0"."tenantId" = $2)) limit $3',
  writeGuestOnlyCheckIn:
    'update "event_registrations" set "updatedAt" = $1, "checked_in_guest_count" = "event_registrations"."checked_in_guest_count" + $2 where (("event_registrations"."id" = $3) and ("event_registrations"."tenantId" = $4) and ("event_registrations"."status" = $5) and ("event_registrations"."userId" = $6)) returning "checked_in_guest_count", "checkInTime", "id"',
  writeRegistrationCheckIn:
    'update "event_registrations" set "updatedAt" = $1, "checked_in_guest_count" = "event_registrations"."checked_in_guest_count" + $2, "checkInTime" = $3 where (("event_registrations"."id" = $4) and ("event_registrations"."tenantId" = $5) and ("event_registrations"."status" = $6) and ("event_registrations"."userId" = $7)) returning "checked_in_guest_count", "checkInTime", "id"',
};

const createCheckInDatabaseFixture = (
  steps: readonly CheckInDatabaseStep[],
  beforeEventLock: Effect.Effect<void> = Effect.void,
) => {
  const completed: CheckInDatabaseStep['operation'][] = [];
  const commands: ('BEGIN' | 'COMMIT' | 'ROLLBACK')[] = [];
  const inserts: (readonly unknown[])[] = [];
  const writes: (
    | 'incrementOptionCheckIns'
    | 'insertCheckInOperation'
    | 'writeRegistrationCheckIn'
  )[] = [];
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.gen(function* () {
        if (statement === checkInStatements.lockEvent) {
          yield* beforeEventLock;
        }
        return yield* Effect.sync(() => {
          const step = steps[completed.length];
          if (!step) {
            throw new Error(`Unexpected check-in fixture SQL: ${statement}`);
          }
          switch (step.operation) {
            case 'failRegistrationScan': {
              expect(statement).toContain(
                `from "${getTableName(eventRegistrations)}"`,
              );
              completed.push(step.operation);
              throw new Error('Injected post-commit ticket read failure');
            }
            case 'readRegistrationScan': {
              expect(statement).toContain(
                `from "${getTableName(eventRegistrations)}"`,
              );
              expect(statement).not.toContain(' for update');
              expect(parameters).toEqual([
                1,
                1,
                'registration',
                1,
                'registration-1',
                'tenant-1',
                1,
              ]);
              completed.push(step.operation);
              return [scannedRegistrationValues(step.row)];
            }
            case 'incrementOptionCheckIns': {
              expect(statement).toBe(checkInStatements.incrementOptionCheckIns);
              expect(parameters).toEqual([
                step.spotIncrement,
                expect.stringMatching(
                  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
                ),
                'option-1',
                'event-1',
              ]);
              completed.push(step.operation);
              writes.push(step.operation);
              return [['option-1']];
            }
            case 'insertCheckInOperation': {
              expect(statement).toMatch(
                /^insert into "event_registration_check_ins"/,
              );
              expect(parameters).toContain('operation-1');
              expect(parameters).toContain('scanner-1');
              expect(parameters).toContain('registration-1');
              expect(parameters).toContain('tenant-1');
              inserts.push([...parameters]);
              completed.push(step.operation);
              writes.push(step.operation);
              return [];
            }
            case 'lockBlockingTransfer': {
              expect(statement).toBe(checkInStatements.lockBlockingTransfer);
              expect(parameters).toEqual([
                'tenant-1',
                'registration-1',
                'open',
                'checkout_pending',
              ]);
              if (step.excludedSourceTransferStatus) {
                expect(parameters).not.toContain(
                  step.excludedSourceTransferStatus,
                );
              }
              completed.push(step.operation);
              return step.row
                ? [
                    [
                      checkInTimestampValue(step.row.expiresAt),
                      step.row.id,
                      step.row.status,
                    ],
                  ]
                : [];
            }
            case 'lockEvent': {
              expect(statement).toBe(checkInStatements.lockEvent);
              expect(parameters).toEqual(['event-1', 'tenant-1']);
              completed.push(step.operation);
              return [
                [
                  checkInTimestampValue(step.row.end),
                  checkInTimestampValue(step.row.start),
                ],
              ];
            }
            case 'lockRegistration': {
              expect(statement).toBe(checkInStatements.lockRegistration);
              expect(parameters).toEqual(['registration-1', 'tenant-1']);
              completed.push(step.operation);
              return [checkInRegistrationValues(step.row)];
            }
            case 'readCheckInOperation': {
              expect(statement).toContain(
                'from "event_registration_check_ins"',
              );
              expect(parameters).toEqual([
                'registration-1',
                'operation-1',
                'tenant-1',
              ]);
              completed.push(step.operation);
              return step.row
                ? [
                    [
                      step.row.actorUserId,
                      step.row.attendeeCheckedIn,
                      checkInTimestampValue(step.row.checkInTime),
                      step.row.expectedAttendeeCheckedIn,
                      step.row.expectedCheckedInGuestCount,
                      step.row.guestCheckInCount,
                    ],
                  ]
                : [];
            }
            case 'readGuestArrivals': {
              expect(statement).toContain(
                `from "${getTableName(eventRegistrationCheckIns)}"`,
              );
              expect(parameters).toEqual([
                'registration-1',
                'tenant-1',
                '2026-09-15T12:05:00.000Z',
                0,
                2,
              ]);
              completed.push(step.operation);
              return [[new Date(checkInNowIso), 2]];
            }
            case 'readOrganizerRegistration': {
              expect(statement).toBe(
                checkInStatements.readOrganizerRegistration,
              );
              expect(parameters).toEqual([
                1,
                'event-1',
                'CONFIRMED',
                'tenant-1',
                'scanner-1',
              ]);
              completed.push(step.operation);
              return step.organizer === false
                ? []
                : [
                    [
                      'organizer-registration-1',
                      { organizingRegistration: true },
                    ],
                  ];
            }
            case 'readRegistration': {
              expect(statement).toBe(checkInStatements.readRegistration);
              expect(parameters).toEqual(['registration-1', 'tenant-1', 1]);
              completed.push(step.operation);
              return [checkInRegistrationValues(step.row)];
            }
            case 'writeRegistrationCheckIn': {
              const timestamp = expect.stringMatching(
                /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
              );
              if (step.preservesCheckInTime) {
                expect(statement).toBe(checkInStatements.writeGuestOnlyCheckIn);
                expect(parameters).toEqual([
                  timestamp,
                  step.guestIncrement,
                  'registration-1',
                  'tenant-1',
                  'CONFIRMED',
                  'attendee-1',
                ]);
              } else {
                expect(statement).toBe(
                  checkInStatements.writeRegistrationCheckIn,
                );
                expect(parameters).toEqual([
                  timestamp,
                  step.guestIncrement,
                  checkInNowIso,
                  'registration-1',
                  'tenant-1',
                  'CONFIRMED',
                  'attendee-1',
                ]);
              }
              completed.push(step.operation);
              writes.push(step.operation);
              return [
                [
                  step.row.checkedInGuestCount,
                  checkInTimestampValue(step.row.checkInTime),
                  step.row.id,
                ],
              ];
            }
            default: {
              throw new Error(
                `Expected check-in fixture ${step.operation}, received SQL: ${statement}`,
              );
            }
          }
        });
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        const step = steps[completed.length];
        expect(step?.operation).toBe(command);
        completed.push(command);
        commands.push(command);
      }),
  });

  return {
    commands,
    databaseLayer,
    expectComplete: () => {
      expect(completed).toEqual(steps.map((step) => step.operation));
    },
    inserts,
    writes,
  };
};

const scannedRegistration: ScannedRegistrationRead = {
  appliedDiscountedPrice: null,
  appliedDiscountType: null,
  basePriceAtRegistration: 0,
  checkedInGuestCount: 0,
  checkInTime: null,
  discountAmount: 0,
  event: {
    end: new Date(Date.now() + 2 * 60 * 60 * 1000),
    start: new Date(Date.now() + 30 * 60 * 1000),
    title: 'City tour',
  },
  eventId: 'event-1',
  guestCount: 0,
  registrationOption: {
    title: 'Participant',
  },
  status: 'CONFIRMED',
  transactions: [],
  user: {
    firstName: 'Alice',
    lastName: 'Doe',
  },
  userId: 'attendee-1',
};

/** The ticket as the post-commit scan read sees it for the check-in fixture. */
const checkInScanRow = (
  overrides: Partial<ScannedRegistrationRead> = {},
): ScannedRegistrationRead => ({
  ...scannedRegistration,
  event: { ...checkInEvent, title: 'City tour' },
  ...overrides,
});

const nonConfirmedRegistrationStatuses = [
  'CANCELLED',
  'PENDING',
  'WAITLIST',
] as const;

describe('registration mutation guard error mapping', () => {
  it.effect('maps only known guard domain failures to conflicts', () =>
    Effect.gen(function* () {
      const transferConflict = yield* mapRegistrationTransferGuardError(
        new RegistrationTransferMutationConflict({
          message: 'Active transfer',
          registrationId: 'registration-1',
          status: 'open',
          transferId: 'transfer-1',
        }),
      ).pipe(Effect.flip);
      expect(transferConflict).toBeInstanceOf(EventRegistrationConflictError);
      expect(transferConflict.message).toContain('active transfer');

      const acquisitionConflict = yield* mapRegistrationAcquisitionGuardError(
        new RegistrationAcquisitionWriteError({
          message: 'Current acquisition owner does not match',
        }),
        'Registration acquisition ownership is inconsistent.',
      ).pipe(Effect.flip);
      expect(acquisitionConflict).toBeInstanceOf(
        EventRegistrationConflictError,
      );
      expect(acquisitionConflict.message).toBe(
        'Registration acquisition ownership is inconsistent.',
      );
    }),
  );

  it.effect('preserves unexpected guard failures as defects', () =>
    Effect.gen(function* () {
      const unexpected = new Error('database unavailable');
      const effects = [
        mapRegistrationTransferGuardError(unexpected),
        mapRegistrationAcquisitionGuardError(
          unexpected,
          'Registration acquisition ownership is inconsistent.',
        ),
      ];

      for (const effect of effects) {
        const exit = yield* effect.pipe(Effect.exit);
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBe(unexpected);
        }
      }
    }),
  );
});

type CurrentOwnerStatusAddonOption = Pick<
  typeof addonToEventRegistrationOptions.$inferSelect,
  'optionalPurchaseQuantity' | 'registrationOptionId'
> &
  Pick<
    typeof eventAddons.$inferSelect,
    | 'allowMultiple'
    | 'allowPurchaseBeforeEvent'
    | 'allowPurchaseDuringEvent'
    | 'description'
    | 'isPaid'
    | 'maxQuantityPerUser'
    | 'stripeTaxRateId'
    | 'title'
  > & {
    readonly addOnId: typeof eventAddons.$inferSelect.id;
    readonly nextPurchaseTaxRateDisplayName: typeof tenantStripeTaxRates.$inferSelect.displayName;
    readonly nextPurchaseTaxRateInclusive:
      null | typeof tenantStripeTaxRates.$inferSelect.inclusive;
    readonly nextPurchaseTaxRatePercentage: typeof tenantStripeTaxRates.$inferSelect.percentage;
    readonly nextPurchaseUnitPrice: typeof eventAddons.$inferSelect.price;
    readonly stockAvailableQuantity: typeof eventAddons.$inferSelect.totalAvailableQuantity;
  };

type CurrentOwnerStatusDatabaseStep =
  | {
      readonly includeOtherTransfer: boolean;
      readonly operation: 'readTransferRefunds';
      readonly rows: readonly CurrentOwnerStatusRefund[];
    }
  | {
      readonly operation: 'readConfiguredAddons';
      readonly rows: readonly CurrentOwnerStatusAddonOption[];
    }
  | {
      readonly operation: 'readOptionTitles';
      readonly rows: readonly Pick<
        typeof eventRegistrationOptions.$inferSelect,
        'id' | 'title'
      >[];
    }
  | {
      readonly operation: 'readOwnerRegistrations';
      readonly rows: readonly CurrentOwnerStatusRegistration[];
    }
  | {
      readonly operation: 'readVisibleTransfers';
      readonly registrationOwned: boolean;
      readonly rows: readonly CurrentOwnerStatusTransfer[];
    }
  | {
      readonly operation: 'recheckOwnership';
      readonly rows: readonly Pick<
        typeof eventRegistrations.$inferSelect,
        'id'
      >[];
    };

type CurrentOwnerStatusPurchase = Pick<
  typeof eventRegistrationAddonPurchases.$inferSelect,
  | 'addonId'
  | 'cancelledQuantity'
  | 'includedQuantity'
  | 'purchasedQuantity'
  | 'quantity'
  | 'redeemedQuantity'
  | 'unitPrice'
> & {
  readonly addOn: Pick<typeof eventAddons.$inferSelect, 'title'>;
};

type CurrentOwnerStatusPurchaseOrder = Pick<
  typeof eventRegistrationAddonPurchaseOrders.$inferSelect,
  'addonId' | 'expiresAt' | 'operationKey' | 'quantity'
> & {
  readonly transaction: null | Pick<
    typeof transactions.$inferSelect,
    'stripeCheckoutUrl'
  >;
};

type CurrentOwnerStatusRefund = Pick<
  typeof registrationTransferRefundPlanItems.$inferSelect,
  'currency' | 'refundAmountDue' | 'transferId'
> & {
  readonly refund: null | Pick<
    typeof transactions.$inferSelect,
    | 'manuallyCreated'
    | 'method'
    | 'status'
    | 'stripeRefundAttempts'
    | 'stripeRefundClaimLeaseExpiresAt'
    | 'stripeRefundClaimLeaseId'
    | 'stripeRefundMaxAttempts'
    | 'stripeRefundNextAttemptAt'
    | 'stripeRefundStatus'
  >;
};

type CurrentOwnerStatusRegistration = Pick<
  typeof eventRegistrations.$inferSelect,
  | 'appliedDiscountedPrice'
  | 'appliedDiscountType'
  | 'basePriceAtRegistration'
  | 'checkInTime'
  | 'discountAmount'
  | 'guestCount'
  | 'id'
  | 'registrationOptionId'
  | 'status'
> & {
  readonly addonPurchaseOrders: readonly CurrentOwnerStatusPurchaseOrder[];
  readonly addonPurchases: readonly CurrentOwnerStatusPurchase[];
  readonly event: Pick<
    typeof eventInstances.$inferSelect,
    'end' | 'start' | 'status'
  >;
  readonly registrationOption: Pick<
    typeof eventRegistrationOptions.$inferSelect,
    | 'cancellationDeadlineHoursBeforeStart'
    | 'organizingRegistration'
    | 'price'
    | 'registeredDescription'
    | 'title'
    | 'transferDeadlineHoursBeforeStart'
  >;
  readonly transactions: readonly Pick<
    typeof transactions.$inferSelect,
    'amount' | 'method' | 'status' | 'stripeCheckoutUrl' | 'type'
  >[];
};

type CurrentOwnerStatusTransfer = Pick<
  typeof registrationTransfers.$inferSelect,
  | 'expiresAt'
  | 'ownershipTransferredAt'
  | 'registrationOptionId'
  | 'sourceRegistrationId'
  | 'sourceUserId'
  | 'status'
> & {
  readonly transferId: typeof registrationTransfers.$inferSelect.id;
};

const currentOwnerStatusTimestamp = (value: Date | null) => value;
const currentOwnerStatusJsonTimestamp = (value: Date | null) =>
  value?.toISOString().replace('Z', '') ?? null;

const currentOwnerStatusRegistrationValues = (
  row: CurrentOwnerStatusRegistration,
) => [
  row.appliedDiscountedPrice,
  row.appliedDiscountType,
  row.basePriceAtRegistration,
  currentOwnerStatusTimestamp(row.checkInTime),
  row.discountAmount,
  row.guestCount,
  row.id,
  row.registrationOptionId,
  row.status,
  row.addonPurchaseOrders.map((order) => ({
    ...order,
    expiresAt: currentOwnerStatusJsonTimestamp(order.expiresAt),
    transaction: order.transaction ? { ...order.transaction } : null,
  })),
  row.addonPurchases.map((purchase) => ({
    ...purchase,
    addOn: { ...purchase.addOn },
  })),
  {
    ...row.event,
    end: currentOwnerStatusJsonTimestamp(row.event.end),
    start: currentOwnerStatusJsonTimestamp(row.event.start),
  },
  { ...row.registrationOption },
  row.transactions.map((transaction) => ({ ...transaction })),
];

const currentOwnerStatusRegistration: CurrentOwnerStatusRegistration = {
  addonPurchaseOrders: [],
  addonPurchases: [],
  appliedDiscountedPrice: null,
  appliedDiscountType: null,
  basePriceAtRegistration: null,
  checkInTime: null,
  discountAmount: null,
  event: {
    end: new Date('2026-09-19T12:00:00.000Z'),
    start: new Date('2026-09-19T09:00:00.000Z'),
    status: 'APPROVED',
  },
  guestCount: 0,
  id: 'registration-1',
  registrationOption: {
    cancellationDeadlineHoursBeforeStart: null,
    organizingRegistration: false,
    price: 1200,
    registeredDescription: null,
    title: 'Participant',
    transferDeadlineHoursBeforeStart: 0,
  },
  registrationOptionId: 'option-1',
  status: 'CONFIRMED',
  transactions: [
    {
      amount: 1200,
      method: 'stripe',
      status: 'successful',
      stripeCheckoutUrl: null,
      type: 'registration',
    },
  ],
};

const currentOwnerStatusStatements = {
  readConfiguredAddons:
    'select "event_addons"."id", "event_addons"."allowMultiple", "event_addons"."allowPurchaseBeforeEvent", "event_addons"."allowPurchaseDuringEvent", "event_addons"."description", "event_addons"."isPaid", "event_addons"."maxQuantityPerUser", "tenant_stripe_tax_rates"."displayName", "tenant_stripe_tax_rates"."inclusive", "tenant_stripe_tax_rates"."percentage", "event_addons"."price", "addon_to_event_registration_options"."optional_purchase_quantity", "addon_to_event_registration_options"."registrationOptionId", "event_addons"."totalAvailableQuantity", "event_addons"."stripeTaxRateId", "event_addons"."title" from "addon_to_event_registration_options" inner join "event_addons" on (("event_addons"."id" = "addon_to_event_registration_options"."addonId") and ("event_addons"."eventId" = "addon_to_event_registration_options"."eventId")) inner join "event_instances" on (("event_instances"."id" = "addon_to_event_registration_options"."eventId") and ("event_instances"."tenantId" = $1)) left join "tenant_stripe_tax_rates" on (("tenant_stripe_tax_rates"."tenantId" = $2) and ("tenant_stripe_tax_rates"."stripeAccountId" = $3) and ("tenant_stripe_tax_rates"."stripeTaxRateId" = "event_addons"."stripeTaxRateId") and ("tenant_stripe_tax_rates"."active" = $4)) where (("addon_to_event_registration_options"."eventId" = $5) and ("addon_to_event_registration_options"."registrationOptionId" in ($6))) order by "addon_to_event_registration_options"."registrationOptionId", "event_addons"."id"',
  readOptionTitles:
    'select "id", "title" from "event_registration_options" where (("event_registration_options"."eventId" = $1) and ("event_registration_options"."id" in ($2)))',
  recheckOwnership:
    'select "d0"."id" as "id" from "event_registrations" as "d0" where (("d0"."eventId" = $1) and ("d0"."id" in ($2)) and (not ("d0"."status" = $3)) and ("d0"."tenantId" = $4) and ("d0"."userId" = $5))',
  visibleTransfersPrefix:
    'select "expires_at", "ownership_transferred_at", "registration_option_id", "source_registration_id", "source_user_id", "status", "id" from "registration_transfers" where (("registration_transfers"."event_id" = $1) and ("registration_transfers"."tenantId" = $2) and ("registration_transfers"."status" in ($3, $4, $5, $6, $7)) and (("registration_transfers"."status" <> \'open\' OR "registration_transfers"."expires_at" > statement_timestamp())) and ',
};

const createCurrentOwnerStatusDatabaseFixture = (
  steps: readonly CurrentOwnerStatusDatabaseStep[],
) => {
  const completed: CurrentOwnerStatusDatabaseStep['operation'][] = [];
  const executeValues: SqlConnection.Connection['executeValues'] = (
    statement,
    parameters,
  ) =>
    Effect.sync(() => {
      const step = steps[completed.length];
      if (!step) {
        throw new Error(`Unexpected owner status fixture SQL: ${statement}`);
      }
      switch (step.operation) {
        case 'readConfiguredAddons': {
          expect(statement).toBe(
            currentOwnerStatusStatements.readConfiguredAddons,
          );
          expect(parameters).toEqual([
            'tenant-1',
            'tenant-1',
            '',
            true,
            'event-1',
            'option-1',
          ]);
          completed.push(step.operation);
          return step.rows.map((row) => [
            row.addOnId,
            row.allowMultiple,
            row.allowPurchaseBeforeEvent,
            row.allowPurchaseDuringEvent,
            row.description,
            row.isPaid,
            row.maxQuantityPerUser,
            row.nextPurchaseTaxRateDisplayName,
            row.nextPurchaseTaxRateInclusive,
            row.nextPurchaseTaxRatePercentage,
            row.nextPurchaseUnitPrice,
            row.optionalPurchaseQuantity,
            row.registrationOptionId,
            row.stockAvailableQuantity,
            row.stripeTaxRateId,
            row.title,
          ]);
        }
        case 'readOptionTitles': {
          expect(statement).toBe(currentOwnerStatusStatements.readOptionTitles);
          expect(parameters).toEqual(['event-1', 'option-1']);
          completed.push(step.operation);
          return step.rows.map((row) => [row.id, row.title]);
        }
        case 'readOwnerRegistrations': {
          expect(
            statement.startsWith(
              'select "d0"."applied_discounted_price" as "appliedDiscountedPrice", "d0"."applied_discount_type" as "appliedDiscountType", "d0"."base_price_at_registration" as "basePriceAtRegistration", "d0"."checkInTime" as "checkInTime", "d0"."discount_amount" as "discountAmount", "d0"."guest_count" as "guestCount", "d0"."id" as "id", "d0"."registrationOptionId" as "registrationOptionId", "d0"."status" as "status", "addonPurchaseOrders"."r" as "addonPurchaseOrders", "addonPurchases"."r" as "addonPurchases", "event"."r" as "event", "registrationOption"."r" as "registrationOption", "transactions"."r" as "transactions" from "event_registrations" as "d0" ',
            ),
          ).toBe(true);
          expect(statement).toContain(
            'where (((("d2"."method" = $1) and ("d2"."status" = $2) and ("d2"."tenantId" = $3) and ("d2"."type" = $4))) and ("d1"."transaction_id" = "d2"."id")) limit $5',
          );
          expect(statement).toContain(
            'where (((("d1"."requested_by_user_id" = $6) and ("d1"."status" = $7) and ("d1"."tenant_id" = $8))) and ("d0"."id" = "d1"."registration_id"))',
          );
          expect(statement).toContain(
            'select "d1"."cancellation_deadline_hours_before_start" as "cancellationDeadlineHoursBeforeStart", "d1"."organizingRegistration" as "organizingRegistration", "d1"."price" as "price", "d1"."registeredDescription" as "registeredDescription", "d1"."title" as "title", "d1"."transfer_deadline_hours_before_start" as "transferDeadlineHoursBeforeStart" from "event_registration_options" as "d1"',
          );
          expect(statement).toContain(
            'select "d1"."amount" as "amount", "d1"."method" as "method", "d1"."status" as "status", "d1"."stripeCheckoutUrl" as "stripeCheckoutUrl", "d1"."type" as "type" from "transactions" as "d1"',
          );
          expect(
            statement.endsWith(
              ' where (("d0"."eventId" = $12) and (not ("d0"."status" = $13)) and ("d0"."tenantId" = $14) and ("d0"."userId" = $15))',
            ),
          ).toBe(true);
          expect(parameters).toEqual([
            'stripe',
            'pending',
            'tenant-1',
            'addon',
            1,
            'scanner-1',
            'pending_payment',
            'tenant-1',
            1,
            1,
            1,
            'event-1',
            'CANCELLED',
            'tenant-1',
            'scanner-1',
          ]);
          completed.push(step.operation);
          return step.rows.map((row) =>
            currentOwnerStatusRegistrationValues(row),
          );
        }
        case 'readTransferRefunds': {
          const transferFilter = step.includeOtherTransfer ? '$2, $3' : '$2';
          const tenantParameter = step.includeOtherTransfer ? '$4' : '$3';
          const amountParameter = step.includeOtherTransfer ? '$5' : '$4';
          expect(statement).toBe(
            'select "registration_transfer_refund_plan_items"."currency", "transactions"."manuallyCreated", "transactions"."method", "transactions"."status", "transactions"."stripe_refund_attempts", "transactions"."stripe_refund_claim_lease_expires_at", "transactions"."stripe_refund_claim_lease_id", "transactions"."stripe_refund_max_attempts", "transactions"."stripe_refund_next_attempt_at", "transactions"."stripe_refund_status", "registration_transfer_refund_plan_items"."refund_amount_due", "registration_transfer_refund_plan_items"."transfer_id" from "registration_transfer_refund_plan_items" left join "transactions" on (("transactions"."id" = "registration_transfer_refund_plan_items"."refund_transaction_id") and ("transactions"."tenantId" = "registration_transfer_refund_plan_items"."tenant_id") and ("transactions"."type" = $1)) where (("registration_transfer_refund_plan_items"."transfer_id" in (' +
              transferFilter +
              ')) and ("registration_transfer_refund_plan_items"."tenant_id" = ' +
              tenantParameter +
              ') and ("registration_transfer_refund_plan_items"."refund_amount_due" > ' +
              amountParameter +
              '))',
          );
          expect(parameters).toEqual([
            'refund',
            'transfer-1',
            ...(step.includeOtherTransfer ? ['transfer-other'] : []),
            'tenant-1',
            0,
          ]);
          completed.push(step.operation);
          return step.rows.map((row) => [
            row.currency,
            row.refund?.manuallyCreated ?? null,
            row.refund?.method ?? null,
            row.refund?.status ?? null,
            row.refund?.stripeRefundAttempts ?? null,
            currentOwnerStatusTimestamp(
              row.refund?.stripeRefundClaimLeaseExpiresAt ?? null,
            ),
            row.refund?.stripeRefundClaimLeaseId ?? null,
            row.refund?.stripeRefundMaxAttempts ?? null,
            currentOwnerStatusTimestamp(
              row.refund?.stripeRefundNextAttemptAt ?? null,
            ),
            row.refund?.stripeRefundStatus ?? null,
            row.refundAmountDue,
            row.transferId,
          ]);
        }
        case 'readVisibleTransfers': {
          expect(statement).toBe(
            currentOwnerStatusStatements.visibleTransfersPrefix +
              (step.registrationOwned
                ? '((("registration_transfers"."source_user_id" = $8) or ("registration_transfers"."source_registration_id" in ($9)))))'
                : '("registration_transfers"."source_user_id" = $8))'),
          );
          expect(parameters).toEqual([
            'event-1',
            'tenant-1',
            'open',
            'checkout_pending',
            'refund_pending',
            'refund_failed',
            'completed',
            'scanner-1',
            ...(step.registrationOwned ? ['registration-1'] : []),
          ]);
          completed.push(step.operation);
          return step.rows.map((row) => [
            currentOwnerStatusTimestamp(row.expiresAt),
            currentOwnerStatusTimestamp(row.ownershipTransferredAt),
            row.registrationOptionId,
            row.sourceRegistrationId,
            row.sourceUserId,
            row.status,
            row.transferId,
          ]);
        }
        case 'recheckOwnership': {
          expect(statement).toBe(currentOwnerStatusStatements.recheckOwnership);
          expect(parameters).toEqual([
            'event-1',
            'registration-1',
            'CANCELLED',
            'tenant-1',
            'scanner-1',
          ]);
          completed.push(step.operation);
          return step.rows.map((row) => [row.id]);
        }
      }
    });
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues,
    transactionControl: () =>
      Effect.die(new Error('Unexpected owner status fixture transaction')),
  });
  return {
    databaseLayer,
    expectComplete: () => {
      expect(completed).toEqual(steps.map((step) => step.operation));
    },
    registrationReadCount: () =>
      completed.filter(
        (operation) =>
          operation === 'readOwnerRegistrations' ||
          operation === 'recheckOwnership',
      ).length,
  };
};

describe('event registration owner add-on status', () => {
  const now = new Date('2026-09-18T09:00:00.000Z');
  const eventStart = new Date('2026-09-19T09:00:00.000Z');
  const eventEnd = new Date('2026-09-19T12:00:00.000Z');
  const availableAddonInput = {
    activeTransfer: false,
    allowMultiple: true,
    allowPurchaseBeforeEvent: true,
    allowPurchaseDuringEvent: false,
    eventEnd,
    eventStart,
    eventStatus: 'APPROVED',
    maxQuantityPerUser: 3,
    now,
    optionalPurchaseQuantity: 2,
    paymentConfigured: true,
    pendingOptionalQuantity: 0,
    pendingOrder: false,
    purchasedOptionalQuantity: 0,
    registrationStatus: 'CONFIRMED',
    stockAvailableQuantity: 4,
    taxConfigured: true,
  } as const;

  it('keeps a free add-on available when no Stripe payment configuration is needed', () => {
    expect(registrationAddonPurchaseAvailability(availableAddonInput)).toEqual({
      currentPurchaseWindow: 'beforeEvent',
      maxPurchasableQuantity: 2,
      purchaseAvailable: true,
      purchaseBlockedReason: 'none',
      purchaseStatus: 'available',
    });
  });

  it('blocks every add-on while any add-on checkout is pending', () => {
    expect(
      registrationAddonPurchaseAvailability({
        ...availableAddonInput,
        pendingOrder: true,
      }),
    ).toEqual({
      currentPurchaseWindow: 'beforeEvent',
      maxPurchasableQuantity: 0,
      purchaseAvailable: false,
      purchaseBlockedReason: 'paymentPending',
      purchaseStatus: 'paymentPending',
    });
  });

  it('allows paid and fulfilled bundles while blocking pending add-on payments', () => {
    const transferableInput = {
      activeTransfer: false,
      eventStart,
      eventStatus: 'APPROVED',
      hasPendingAddonOrder: false,
      now,
      registrationStatus: 'CONFIRMED',
      transferDeadlineHoursBeforeStart: 0,
    } as const;

    expect(registrationTransferBlockedReason(transferableInput)).toBe('none');
    expect(
      registrationTransferBlockedReason({
        ...transferableInput,
        hasPendingAddonOrder: true,
      }),
    ).toBe('addonPaymentPending');
    expect(
      registrationTransferBlockedReason({
        ...transferableInput,
        activeTransfer: true,
      }),
    ).toBe('activeTransfer');
  });

  it('removes internal causes before an add-on purchase error crosses RPC', () => {
    const originalError = new Error(
      'duplicate key violates secret_constraint_name',
    );
    const sanitized = withoutRegistrationInternalErrorCause(
      Object.assign(
        new EventRegistrationInternalError({
          message: 'Add-on purchase reservation failed',
        }),
        { cause: originalError },
      ),
    );

    expect(sanitized.message).toBe('Add-on purchase reservation failed');
    expect(sanitized).not.toHaveProperty('cause');
  });

  it.effect(
    'removes internal causes before a registration mutation error crosses RPC',
    () =>
      Effect.gen(function* () {
        const originalError = new Error(
          'duplicate key violates secret_constraint_name',
        );
        const sanitized = yield* mapRegistrationMutationInternalError(
          Object.assign(
            new EventRegistrationInternalError({
              message: 'Registration payment setup failed',
            }),
            { cause: originalError },
          ),
        ).pipe(Effect.flip);

        expect(sanitized.message).toBe('Registration payment setup failed');
        expect(sanitized).not.toHaveProperty('cause');
      }),
  );

  it.effect(
    'directs an unknown registration result to current ticket and payment review',
    () =>
      Effect.gen(function* () {
        const logs: Record<string, unknown>[] = [];
        const logger = Logger.make(({ fiber }) => {
          logs.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
        });
        const failure = new Error('private checkout transport failure');
        const error = yield* mapRegistrationMutationInternalError(failure).pipe(
          Effect.flip,
          Effect.provide(Logger.layer([logger])),
        );

        expect(error).toBeInstanceOf(EventRegistrationInternalError);
        expect(error.message).toBe(
          'The result of this request could not be confirmed. Open the event again and review your ticket and payment status before taking another action.',
        );
        expect(error).not.toHaveProperty('cause');
        expect(logs).toContainEqual({ cause: failure });
      }),
  );

  it.effect(
    'preserves a known registration conflict without suggesting a repeat',
    () =>
      Effect.gen(function* () {
        const conflict = new EventRegistrationConflictError({
          message: 'The selected sign-up choice is full.',
        });
        const error = yield* mapRegistrationMutationInternalError(
          conflict,
        ).pipe(Effect.flip);

        expect(error).toBe(conflict);
      }),
  );

  it.effect(
    'returns every configured add-on and owner-scoped pending checkout recovery data',
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-20T13:00:00.000Z'));
        const pendingCheckoutExpiresAt = new Date('2026-09-18T09:30:00.000Z');
        const includedPurchase: CurrentOwnerStatusPurchase = {
          addOn: { title: 'Included lunch' },
          addonId: 'addon-included',
          cancelledQuantity: 0,
          includedQuantity: 2,
          purchasedQuantity: 1,
          quantity: 3,
          redeemedQuantity: 0,
          unitPrice: 0,
        };
        const baseRegistration: CurrentOwnerStatusRegistration = {
          addonPurchaseOrders: [],
          addonPurchases: [includedPurchase],
          appliedDiscountedPrice: null,
          appliedDiscountType: null,
          basePriceAtRegistration: 1200,
          checkInTime: null,
          discountAmount: 0,
          event: {
            end: eventEnd,
            start: eventStart,
            status: 'APPROVED',
          },
          guestCount: 0,
          id: 'registration-1',
          registrationOption: {
            cancellationDeadlineHoursBeforeStart: null,
            organizingRegistration: false,
            price: 1200,
            registeredDescription: null,
            title: 'Participant',
            transferDeadlineHoursBeforeStart: 0,
          },
          registrationOptionId: 'option-1',
          status: 'CONFIRMED',
          transactions: [
            {
              amount: 1200,
              method: 'stripe',
              status: 'successful',
              stripeCheckoutUrl: null,
              type: 'registration',
            },
          ],
        };
        const registrationAddOnOptions: readonly CurrentOwnerStatusAddonOption[] =
          [
            {
              addOnId: 'addon-included',
              allowMultiple: true,
              allowPurchaseBeforeEvent: true,
              allowPurchaseDuringEvent: false,
              description: 'Included with the registration',
              isPaid: false,
              maxQuantityPerUser: 3,
              nextPurchaseTaxRateDisplayName: null,
              nextPurchaseTaxRateInclusive: null,
              nextPurchaseTaxRatePercentage: null,
              nextPurchaseUnitPrice: 0,
              optionalPurchaseQuantity: 0,
              registrationOptionId: 'option-1',
              stockAvailableQuantity: 5,
              stripeTaxRateId: null,
              title: 'Included lunch',
            },
            {
              addOnId: 'addon-free',
              allowMultiple: true,
              allowPurchaseBeforeEvent: true,
              allowPurchaseDuringEvent: false,
              description: null,
              isPaid: false,
              maxQuantityPerUser: 3,
              nextPurchaseTaxRateDisplayName: null,
              nextPurchaseTaxRateInclusive: null,
              nextPurchaseTaxRatePercentage: null,
              nextPurchaseUnitPrice: 0,
              optionalPurchaseQuantity: 2,
              registrationOptionId: 'option-1',
              stockAvailableQuantity: 4,
              stripeTaxRateId: null,
              title: 'Free city map',
            },
            {
              addOnId: 'addon-paid',
              allowMultiple: true,
              allowPurchaseBeforeEvent: true,
              allowPurchaseDuringEvent: true,
              description: 'A paid upgrade',
              isPaid: true,
              maxQuantityPerUser: 3,
              nextPurchaseTaxRateDisplayName: 'VAT',
              nextPurchaseTaxRateInclusive: false,
              nextPurchaseTaxRatePercentage: '21',
              nextPurchaseUnitPrice: 499,
              optionalPurchaseQuantity: 3,
              registrationOptionId: 'option-1',
              stockAvailableQuantity: 3,
              stripeTaxRateId: 'txr_21',
              title: 'Paid upgrade',
            },
          ];
        const statusReadSteps = (
          row: CurrentOwnerStatusRegistration,
        ): readonly CurrentOwnerStatusDatabaseStep[] => [
          { operation: 'readOwnerRegistrations', rows: [row] },
          { operation: 'readConfiguredAddons', rows: registrationAddOnOptions },
          {
            operation: 'readVisibleTransfers',
            registrationOwned: true,
            rows: [],
          },
        ];
        const fixture = createCurrentOwnerStatusDatabaseFixture([
          ...statusReadSteps(baseRegistration),
          ...statusReadSteps({
            ...baseRegistration,
            addonPurchaseOrders: [
              {
                addonId: 'addon-paid',
                expiresAt: pendingCheckoutExpiresAt,
                operationKey: 'operation-paid-1',
                quantity: 2,
                transaction: {
                  stripeCheckoutUrl:
                    'https://checkout.stripe.com/c/pay/cs_test_addon',
                },
              },
            ],
          }),
          ...statusReadSteps({
            ...baseRegistration,
            addonPurchases: [
              {
                ...includedPurchase,
                cancelledQuantity: 1,
                redeemedQuantity: 1,
              },
            ],
          }),
        ]);
        const getRegistrationStatus = () =>
          eventRegistrationHandlers['events.getRegistrationStatus'](
            { eventId: 'event-1' },
            handlerOptions('events.getRegistrationStatus'),
          ).pipe(
            Effect.provide(
              createSqlContextLayer({
                databaseLayer: fixture.databaseLayer,
                nowIso: now.toISOString(),
              }),
            ),
          );

        const availableResult = yield* getRegistrationStatus();
        const availableRegistration = availableResult.registrations[0];
        expect(availableRegistration).toBeDefined();
        expect(availableResult.outgoingTransfers).toEqual([]);
        expect(fixture.registrationReadCount()).toBe(1);
        expect(
          availableRegistration?.registrationAddOns.map(
            ({ addOnId }) => addOnId,
          ),
        ).toEqual(['addon-included', 'addon-free', 'addon-paid']);
        expect(availableRegistration?.registrationAddOns[0]).toEqual(
          expect.objectContaining({
            cancelledQuantity: 0,
            includedQuantity: 2,
            remainingQuantity: 3,
            settledPurchasedQuantity: 1,
            totalQuantity: 3,
          }),
        );
        expect(availableRegistration?.registrationAddOns[1]).toEqual(
          expect.objectContaining({
            maxPurchasableQuantity: 2,
            purchaseAvailable: true,
            purchaseBlockedReason: 'none',
            purchaseStatus: 'available',
          }),
        );
        expect(availableRegistration?.registrationAddOns[2]).toEqual(
          expect.objectContaining({
            nextPurchaseUnitGrossAmount: 604,
            nextPurchaseUnitTaxAmount: 105,
            purchaseBlockedReason: 'paymentUnavailable',
          }),
        );
        expect(availableRegistration).toEqual(
          expect.objectContaining({
            cancellationAvailable: true,
            cancellationBlockedReason: 'none',
            organizingRegistration: false,
            transferAvailable: true,
            transferBlockedReason: 'none',
          }),
        );

        const pendingResult = yield* getRegistrationStatus();
        const pendingRegistration = pendingResult.registrations[0];
        expect(
          pendingRegistration?.registrationAddOns.every(
            (addOn) =>
              addOn.purchaseStatus === 'paymentPending' &&
              addOn.maxPurchasableQuantity === 0,
          ),
        ).toBe(true);
        expect(pendingRegistration?.registrationAddOns[1]).toEqual(
          expect.objectContaining({
            pendingCheckoutExpiresAt: null,
            pendingCheckoutUrl: null,
            pendingOperationKey: null,
            pendingQuantity: 0,
          }),
        );
        expect(pendingRegistration?.registrationAddOns[2]).toEqual(
          expect.objectContaining({
            pendingCheckoutExpired: true,
            pendingCheckoutExpiresAt: pendingCheckoutExpiresAt.toISOString(),
            pendingCheckoutUrl:
              'https://checkout.stripe.com/c/pay/cs_test_addon',
            pendingOperationKey: 'operation-paid-1',
            pendingQuantity: 2,
          }),
        );
        expect(pendingRegistration?.registrationAddOns[2]).not.toHaveProperty(
          'stripeTaxRateId',
        );
        expect(pendingRegistration).toEqual(
          expect.objectContaining({
            transferAvailable: false,
            transferBlockedReason: 'addonPaymentPending',
          }),
        );

        const fulfillmentResult = yield* getRegistrationStatus();
        expect(fulfillmentResult.registrations[0]).toEqual(
          expect.objectContaining({
            transferAvailable: true,
            transferBlockedReason: 'none',
          }),
        );
        expect(
          fulfillmentResult.registrations[0]?.registrationAddOns[0],
        ).toEqual(
          expect.objectContaining({
            cancelledQuantity: 1,
            redeemedQuantity: 1,
            remainingQuantity: 1,
          }),
        );
        expect(fixture.registrationReadCount()).toBe(3);
        fixture.expectComplete();
      }).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers()))),
  );

  it.effect(
    'keeps the paid transfer refund visible to the previous owner after ticket ownership moves',
    () =>
      Effect.gen(function* () {
        const transferredAt = new Date('2026-09-18T08:00:00.000Z');
        const cases: readonly {
          expectedRefundStatus: 'completed' | 'needsAttention' | 'processing';
          refundTransactionStatus: NonNullable<
            CurrentOwnerStatusRefund['refund']
          >['status'];
          stripeRefundStatus: NonNullable<
            CurrentOwnerStatusRefund['refund']
          >['stripeRefundStatus'];
          transferStatus: CurrentOwnerStatusTransfer['status'];
        }[] = [
          {
            expectedRefundStatus: 'processing',
            refundTransactionStatus: 'pending',
            stripeRefundStatus: 'pending',
            transferStatus: 'refund_pending',
          },
          {
            expectedRefundStatus: 'needsAttention',
            refundTransactionStatus: 'pending',
            stripeRefundStatus: 'pending',
            transferStatus: 'refund_failed',
          },
          {
            expectedRefundStatus: 'completed',
            refundTransactionStatus: 'successful',
            stripeRefundStatus: 'succeeded',
            transferStatus: 'completed',
          },
        ];

        for (const lifecycleCase of cases) {
          const fixture = createCurrentOwnerStatusDatabaseFixture([
            { operation: 'readOwnerRegistrations', rows: [] },
            {
              operation: 'readVisibleTransfers',
              registrationOwned: false,
              rows: [
                {
                  expiresAt: new Date('2026-09-18T07:00:00.000Z'),
                  ownershipTransferredAt: transferredAt,
                  registrationOptionId: 'option-1',
                  sourceRegistrationId: 'registration-1',
                  sourceUserId: 'scanner-1',
                  status: lifecycleCase.transferStatus,
                  transferId: 'transfer-1',
                },
                // Deliberately inject an invalid response row to preserve the
                // defensive owner-filter assertion. The verified SQL predicate
                // excludes this row; it is not a possible PostgreSQL result.
                {
                  expiresAt: new Date('2026-09-18T07:00:00.000Z'),
                  ownershipTransferredAt: transferredAt,
                  registrationOptionId: 'option-other',
                  sourceRegistrationId: 'registration-other',
                  sourceUserId: 'other-user',
                  status: lifecycleCase.transferStatus,
                  transferId: 'transfer-other',
                },
              ],
            },
            {
              includeOtherTransfer: true,
              operation: 'readTransferRefunds',
              rows: [
                {
                  currency: 'EUR',
                  refund: {
                    manuallyCreated: false,
                    method: 'stripe',
                    status: lifecycleCase.refundTransactionStatus,
                    stripeRefundAttempts: 1,
                    stripeRefundClaimLeaseExpiresAt: null,
                    stripeRefundClaimLeaseId: null,
                    stripeRefundMaxAttempts: 8,
                    stripeRefundNextAttemptAt:
                      lifecycleCase.refundTransactionStatus === 'pending'
                        ? new Date('2026-09-18T08:10:00.000Z')
                        : null,
                    stripeRefundStatus: lifecycleCase.stripeRefundStatus,
                  },
                  refundAmountDue: 1200,
                  transferId: 'transfer-1',
                },
              ],
            },
            {
              operation: 'readOptionTitles',
              rows: [{ id: 'option-1', title: 'Participant ticket' }],
            },
          ]);
          const result = yield* eventRegistrationHandlers[
            'events.getRegistrationStatus'
          ](
            { eventId: 'event-1' },
            handlerOptions('events.getRegistrationStatus'),
          ).pipe(
            Effect.provide(
              createSqlContextLayer({ databaseLayer: fixture.databaseLayer }),
            ),
          );

          expect(result).toEqual({
            isRegistered: false,
            outgoingTransfers: [
              {
                currency: 'EUR',
                refundAmount: 1200,
                refundStatus: lifecycleCase.expectedRefundStatus,
                registrationOptionTitle: 'Participant ticket',
                transferId: 'transfer-1',
                transferredAt: transferredAt.toISOString(),
              },
            ],
            registrations: [],
          });
          expect(fixture.registrationReadCount()).toBe(1);
          fixture.expectComplete();
        }
      }),
  );

  it.effect(
    'drops a stale owned registration when the later transfer query observes the ownership move',
    () =>
      Effect.gen(function* () {
        const transferredAt = new Date('2026-09-18T08:00:00.000Z');
        const fixture = createCurrentOwnerStatusDatabaseFixture([
          {
            operation: 'readOwnerRegistrations',
            rows: [currentOwnerStatusRegistration],
          },
          { operation: 'readConfiguredAddons', rows: [] },
          {
            operation: 'readVisibleTransfers',
            registrationOwned: true,
            rows: [
              {
                expiresAt: new Date('2026-09-18T07:00:00.000Z'),
                ownershipTransferredAt: transferredAt,
                registrationOptionId: 'option-1',
                sourceRegistrationId: 'registration-1',
                sourceUserId: 'scanner-1',
                status: 'completed',
                transferId: 'transfer-1',
              },
            ],
          },
          { operation: 'recheckOwnership', rows: [] },
          {
            includeOtherTransfer: false,
            operation: 'readTransferRefunds',
            rows: [],
          },
          {
            operation: 'readOptionTitles',
            rows: [{ id: 'option-1', title: 'Participant ticket' }],
          },
        ]);

        const result = yield* eventRegistrationHandlers[
          'events.getRegistrationStatus'
        ](
          { eventId: 'event-1' },
          handlerOptions('events.getRegistrationStatus'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({ databaseLayer: fixture.databaseLayer }),
          ),
        );

        expect(result).toEqual({
          isRegistered: false,
          outgoingTransfers: [
            {
              currency: 'EUR',
              refundAmount: 0,
              refundStatus: 'notRequired',
              registrationOptionTitle: 'Participant ticket',
              transferId: 'transfer-1',
              transferredAt: transferredAt.toISOString(),
            },
          ],
          registrations: [],
        });
        expect(fixture.registrationReadCount()).toBe(2);
        fixture.expectComplete();
      }),
  );
});

type TrustedUrlPaymentClaim = Pick<
  typeof transactions.$inferSelect,
  | 'amount'
  | 'appFee'
  | 'currency'
  | 'id'
  | 'stripeAccountId'
  | 'stripeCheckoutIncidentSessionId'
  | 'stripeCheckoutRequest'
  | 'stripeCheckoutSessionId'
  | 'stripeCheckoutUrl'
  | 'targetUserId'
>;

const createTrustedUrlDatabaseFixture = () => {
  let claim: TrustedUrlPaymentClaim | undefined;
  let registrationId: string | undefined;
  let transactionOpen = false;
  let cardOwnerLocked = false;
  let bindingCount = 0;
  const commands: ('BEGIN' | 'COMMIT' | 'ROLLBACK')[] = [];
  const requireClaim = () => {
    if (!claim) throw new Error('Trusted URL fixture payment claim is missing');
    return claim;
  };
  const requireRegistrationId = () => {
    if (!registrationId)
      throw new Error('Trusted URL fixture registration is missing');
    return registrationId;
  };
  const claimValues = (row: TrustedUrlPaymentClaim) => [
    row.amount,
    row.appFee,
    row.currency,
    row.id,
    row.stripeAccountId,
    row.stripeCheckoutIncidentSessionId,
    row.stripeCheckoutRequest,
    row.stripeCheckoutSessionId,
    row.stripeCheckoutUrl,
    row.targetUserId,
  ];
  const claimTuple = () => {
    const row = requireClaim();
    return [
      row.id,
      1000,
      35,
      'EUR',
      'event-1',
      requireRegistrationId(),
      'stripe',
      'acct_123',
      JSON.stringify(row.stripeCheckoutRequest),
      'attendee-1',
      'tenant-1',
      'registration',
    ];
  };
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        if (
          statement ===
          'select "id" from "tenants" where "tenants"."id" = $1 for key share'
        ) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual(['tenant-1']);
          return [['tenant-1']];
        }
        if (
          statement ===
          'select "id" from "event_instances" where (("event_instances"."id" = $1) and ("event_instances"."tenantId" = $2)) for update'
        ) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual(['event-1', 'tenant-1']);
          return [['event-1']];
        }
        if (
          statement ===
          'select "id", "required" from "event_registration_questions" where (("event_registration_questions"."eventId" = $1) and ("event_registration_questions"."registrationOptionId" = $2)) order by "event_registration_questions"."id" for share'
        ) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual(['event-1', 'option-1']);
          return [];
        }
        if (
          statement.startsWith(
            `insert into "${getTableName(eventRegistrations)}"`,
          )
        ) {
          expect(transactionOpen).toBe(true);
          expect(registrationId).toBeUndefined();
          expect(statement).toContain('returning "id"');
          const id = Schema.decodeUnknownSync(Schema.String)(parameters[3]);
          expect(parameters).toEqual([
            null,
            null,
            1000,
            id,
            'tenant-1',
            0,
            'event-1',
            0,
            'option-1',
            'PENDING',
            'txr_123',
            'VAT',
            true,
            '19',
            'attendee-1',
          ]);
          registrationId = id;
          return [[id]];
        }
        if (
          statement.startsWith(`insert into "${getTableName(transactions)}"`)
        ) {
          expect(transactionOpen).toBe(true);
          expect(registrationId).toBeDefined();
          expect(claim).toBeUndefined();
          const id = Schema.decodeUnknownSync(Schema.String)(parameters[0]);
          const request = Schema.decodeUnknownSync(
            Schema.fromJsonString(RegistrationCheckoutSnapshotSchema),
          )(parameters[12]);
          expect(parameters).toEqual([
            id,
            'tenant-1',
            1000,
            35,
            'Registration for event Trusted URL event event-1',
            'EUR',
            'event-1',
            requireRegistrationId(),
            'attendee-1',
            'stripe',
            'pending',
            'acct_123',
            JSON.stringify(request),
            'attendee-1',
            'registration',
          ]);
          expect(request.eventUrl).toBe(
            'https://tenant.example.com/events/event-1',
          );
          expect(request.customerEmail).toBe('attendee-1@example.com');
          claim = {
            amount: 1000,
            appFee: 35,
            currency: 'EUR',
            id,
            stripeAccountId: 'acct_123',
            stripeCheckoutIncidentSessionId: null,
            stripeCheckoutRequest: request,
            stripeCheckoutSessionId: null,
            stripeCheckoutUrl: null,
            targetUserId: 'attendee-1',
          };
          return [claimValues(claim)];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationOptions)}"`,
          )
        ) {
          expect(transactionOpen).toBe(true);
          expect(statement).toContain(
            `"${eventRegistrationOptions.reservedSpots.name}" +`,
          );
          expect(parameters).toEqual([
            1,
            expect.any(String),
            'option-1',
            'event-1',
            1,
          ]);
          return [['option-1']];
        }
        if (statement.startsWith(`update "${getTableName(transactions)}"`)) {
          expect(transactionOpen).toBe(true);
          const current = requireClaim();
          expect(parameters).toEqual([
            expect.any(String),
            0,
            null,
            null,
            null,
            expect.any(String),
            'cs_test_123',
            'https://checkout.stripe.com/c/pay/cs_test_123',
            ...claimTuple(),
            'pending',
          ]);
          expect(statement).toContain(
            `"${transactions.stripeCheckoutCancellationRequestedAt.name}" is null`,
          );
          expect(statement).toContain(
            `"${transactions.stripeCheckoutIncidentSessionId.name}" is null`,
          );
          expect(statement).toContain(
            `"${transactions.stripeCheckoutSessionId.name}" is null`,
          );
          expect(statement).toContain(
            `"${transactions.stripeCheckoutUrl.name}" is null`,
          );
          expect(current.stripeCheckoutSessionId).toBeNull();
          expect(current.stripeCheckoutUrl).toBeNull();
          claim = {
            ...current,
            stripeCheckoutSessionId: 'cs_test_123',
            stripeCheckoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
          };
          bindingCount += 1;
          return [[current.id]];
        }
        if (!statement.startsWith('select '))
          throw new Error(`Unexpected trusted URL fixture SQL: ${statement}`);
        if (
          statement.includes(
            ` from "${getTableName(eventRegistrationOptions)}"`,
          )
        ) {
          if (!statement.includes(' for update')) {
            expect(parameters).toEqual([1, 'event-1', 'option-1', 1]);
            if (transactionOpen) {
              expect(statement).toContain(
                'select "d0"."closeRegistrationTime" as "closeRegistrationTime", "d0"."id" as "id", "d0"."isPaid" as "isPaid"',
              );
              expect(statement).not.toContain('"questions"');
              return [
                [
                  new Date('2099-01-02T00:00:00.000Z'),
                  'option-1',
                  true,
                  new Date('2000-01-01T00:00:00.000Z'),
                  false,
                  1000,
                  'fcfs',
                  [],
                  'txr_123',
                  {
                    start: '2099-01-01T12:00:00.000',
                    status: 'APPROVED',
                    tenantId: 'tenant-1',
                  },
                ],
              ];
            }
            return [
              [
                new Date('2099-01-02T00:00:00.000Z'),
                0,
                'event-1',
                'option-1',
                true,
                new Date('2000-01-01T00:00:00.000Z'),
                false,
                1000,
                'fcfs',
                0,
                [],
                10,
                'txr_123',
                {
                  start: '2099-01-01T12:00:00.000',
                  status: 'APPROVED',
                  tenantId: 'tenant-1',
                  title: 'Trusted URL event',
                },
                [],
              ],
            ];
          }
          expect(transactionOpen).toBe(true);
          if (statement.includes(' inner join ')) {
            expect(parameters).toEqual(['tenant-1', 'option-1', 'event-1']);
            return [
              [
                new Date('2099-01-02T00:00:00.000Z'),
                'APPROVED',
                new Date('2000-01-01T00:00:00.000Z'),
                false,
                'fcfs',
                [],
              ],
            ];
          }
          expect(parameters).toEqual(['option-1', 'event-1']);
          return [['txr_123']];
        }
        if (statement.includes(` from "${getTableName(eventRegistrations)}"`)) {
          if (statement.includes(' for update')) {
            expect(transactionOpen).toBe(true);
            expect(registrationId).toBeDefined();
            expect(statement).toMatch(/^select "status" from /);
            expect(parameters).toEqual([
              requireRegistrationId(),
              'event-1',
              'tenant-1',
            ]);
            return [['PENDING']];
          }
          expect(registrationId).toBeUndefined();
          expect(parameters).toEqual([
            'event-1',
            'CANCELLED',
            'tenant-1',
            'attendee-1',
            ...(transactionOpen ? [] : [1]),
          ]);
          return [];
        }
        if (statement.includes(` from "${getTableName(transactions)}"`)) {
          expect(transactionOpen).toBe(true);
          expect(statement).toContain(' for update');
          expect(statement).toContain(
            `select "${transactions.stripeCheckoutCancellationRequestedAt.name}", "${transactions.stripeCheckoutIncidentSessionId.name}",`,
          );
          expect(parameters).toEqual([...claimTuple(), 'pending']);
          const current = requireClaim();
          return [
            [
              null,
              current.stripeCheckoutIncidentSessionId,
              current.stripeCheckoutSessionId,
              current.stripeCheckoutUrl,
            ],
          ];
        }
        if (statement.includes(` from "${getTableName(eventAddons)}"`)) {
          if (transactionOpen) {
            expect(parameters).toEqual(['event-1', 'option-1']);
            expect(statement).toContain('"event_addons"."isPaid"');
            expect(statement).not.toContain('"totalAvailableQuantity"');
            return [];
          }
          expect(parameters).toEqual([
            'tenant-1',
            'acct_123',
            true,
            true,
            'event-1',
            'option-1',
          ]);
          return [];
        }
        if (
          statement ===
          'select pg_advisory_xact_lock_shared(hashtextextended($1, 0))'
        ) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual(['evorto:user-discount-cards:attendee-1']);
          cardOwnerLocked = true;
          return [];
        }
        if (statement.includes(' from "user_discount_cards"')) {
          if (transactionOpen) {
            expect(cardOwnerLocked).toBe(true);
            expect(parameters).toEqual(['attendee-1']);
            expect(statement).toContain(
              'order by "user_discount_cards"."id" for share',
            );
            expect(statement).not.toContain('"status" =');
          } else {
            expect(parameters).toEqual(['verified', 'attendee-1']);
          }
          return [];
        }
        if (statement.includes(' from "event_registration_option_discounts"')) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual(['option-1']);
          return [];
        }
        if (
          statement.includes(' from "tenants"') &&
          statement.includes('"discountProviders"')
        ) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual(['tenant-1', 1]);
          return [[{ esnCard: { config: {}, status: 'disabled' } }]];
        }
        if (
          statement.includes(` from "${getTableName(tenantStripeTaxRates)}"`)
        ) {
          if (statement.includes(' for update')) {
            expect(transactionOpen).toBe(true);
            expect(parameters).toEqual([
              'tenant-1',
              'acct_123',
              true,
              true,
              'txr_123',
            ]);
            return [['VAT', true, '19', 'txr_123']];
          }
          expect(parameters).toEqual([
            true,
            true,
            'acct_123',
            'txr_123',
            'tenant-1',
            1,
          ]);
          return [['VAT', true, '19']];
        }
        if (
          statement ===
          `select "max_active_registrations_per_user" from "${getTableName(tenants)}" where "${getTableName(tenants)}"."id" = $1`
        ) {
          expect(transactionOpen).toBe(true);
          expect(parameters).toEqual([tenant.id]);
          return [[tenant.maxActiveRegistrationsPerUser]];
        }
        expect(transactionOpen).toBe(true);
        expect(statement).toContain(' for update');
        if (statement.includes(` from "${getTableName(usersToTenants)}"`)) {
          expect(parameters).toEqual(['tenant-1', 'attendee-1']);
          return [['membership-1']];
        }
        if (statement.includes(` from "${getTableName(rolesToTenantUsers)}"`)) {
          expect(parameters).toEqual(['tenant-1', 'membership-1']);
          return [];
        }
        if (statement.includes(` from "${getTableName(tenants)}"`)) {
          expect(parameters).toEqual(['tenant-1']);
          if (statement.startsWith('select "id" ')) return [['tenant-1']];
          expect(statement).toContain('"reduced_application_fee_eligible"');
          return [[false, 'acct_123']];
        }
        throw new Error(`Unexpected trusted URL fixture SQL: ${statement}`);
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        if (command === 'BEGIN') {
          expect(transactionOpen).toBe(false);
          transactionOpen = true;
        } else {
          expect(transactionOpen).toBe(true);
          transactionOpen = false;
        }
        cardOwnerLocked = false;
        commands.push(command);
      }),
  });
  return {
    databaseLayer,
    expectComplete: () => {
      expect(commands).toEqual(['BEGIN', 'COMMIT', 'BEGIN', 'COMMIT']);
      expect(bindingCount).toBe(1);
      expect(transactionOpen).toBe(false);
    },
  };
};

describe('event registration trusted URLs', () => {
  it.effect(
    'ignores forged request origins when creating Stripe checkout return URLs',
    () =>
      Effect.gen(function* () {
        const createCheckoutSession = vi.fn(
          (parameters?: Stripe.Checkout.SessionCreateParams) => {
            if (!parameters) {
              throw new TypeError('Expected the trusted URL checkout request');
            }
            const metadata = parameters.metadata;
            if (
              typeof metadata?.['registrationId'] !== 'string' ||
              typeof metadata['tenantId'] !== 'string' ||
              typeof metadata['transactionId'] !== 'string' ||
              typeof metadata['userId'] !== 'string' ||
              typeof parameters.expires_at !== 'number' ||
              typeof parameters.customer_email !== 'string' ||
              typeof parameters.success_url !== 'string' ||
              typeof parameters.cancel_url !== 'string'
            ) {
              throw new TypeError(
                'Expected the complete trusted URL checkout request',
              );
            }
            expect(Object.keys(metadata).toSorted()).toEqual([
              'registrationId',
              'tenantId',
              'transactionId',
              'userId',
            ]);
            expect(parameters.line_items).toEqual([
              expect.objectContaining({
                price_data: expect.objectContaining({
                  currency: 'EUR',
                  unit_amount: 1000,
                }),
                quantity: 1,
              }),
            ]);
            expect(parameters.mode).toBe('payment');
            return Promise.resolve({
              ...checkoutSessionResponse({
                id: 'cs_test_123',
                url: 'https://checkout.stripe.com/c/pay/cs_test_123',
              }),
              amount_subtotal: 1000,
              amount_total: 1000,
              cancel_url: parameters.cancel_url,
              currency: 'eur',
              customer_email: parameters.customer_email,
              expires_at: parameters.expires_at,
              metadata: {
                registrationId: metadata['registrationId'],
                tenantId: metadata['tenantId'],
                transactionId: metadata['transactionId'],
                userId: metadata['userId'],
              },
              mode: 'payment' as const,
              payment_status: 'unpaid' as const,
              success_url: parameters.success_url,
            });
          },
        );
        const stripe = createStripeClientDouble({ createCheckoutSession });
        const fixture = createTrustedUrlDatabaseFixture();
        const attackerOptions = {
          headers: Headers.fromInput({
            host: 'attacker.example',
            origin: 'https://attacker.example',
            'x-forwarded-host': 'attacker.example',
            'x-forwarded-proto': 'https',
          }),
        };

        yield* eventRegistrationHandlers['events.registerForEvent'](
          {
            eventId: 'event-1',
            guestCount: 0,
            registrationOptionId: 'option-1',
          },
          handlerOptions('events.registerForEvent', attackerOptions.headers),
        ).pipe(
          Effect.provide(EventRegistrationService.Default),
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              stripe,
              tenant: {
                ...tenant,
                stripeAccountId: 'acct_123',
              },
              user: createUser({ id: 'attendee-1' }),
            }),
          ),
          Effect.provide(registrationConfigProviderLayer),
        );

        fixture.expectComplete();
        expect(createCheckoutSession).toHaveBeenCalledOnce();
        expect(createCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            cancel_url:
              'https://tenant.example.com/events/event-1?registrationStatus=cancel',
            success_url:
              'https://tenant.example.com/events/event-1?registrationStatus=success',
          }),
          expect.objectContaining({
            stripeAccount: 'acct_123',
          }),
        );
        expect(JSON.stringify(createCheckoutSession.mock.calls)).not.toContain(
          'attacker.example',
        );
      }),
  );
});

type CancellationLockedRegistration = Pick<
  CancellationRegistrationRead,
  | 'checkInTime'
  | 'eventId'
  | 'guestCount'
  | 'id'
  | 'registrationOptionId'
  | 'status'
  | 'userId'
>;

type CancellationRegistrationRead = Pick<
  typeof eventRegistrations.$inferSelect,
  | 'checkInTime'
  | 'eventId'
  | 'guestCount'
  | 'id'
  | 'registrationOptionId'
  | 'status'
  | 'userId'
> & {
  readonly addonPurchases: readonly Pick<
    typeof eventRegistrationAddonPurchases.$inferSelect,
    'addonId' | 'purchasedQuantity' | 'quantity'
  >[];
  readonly event: Pick<typeof eventInstances.$inferSelect, 'start' | 'title'>;
  readonly registrationOption: Pick<
    typeof eventRegistrationOptions.$inferSelect,
    'cancellationDeadlineHoursBeforeStart' | 'id' | 'refundFeesOnCancellation'
  > & {
    readonly eventRegistrations: readonly (Pick<
      typeof eventRegistrations.$inferSelect,
      'id' | 'status'
    > & {
      readonly user: null | Pick<
        typeof users.$inferSelect,
        'communicationEmail' | 'email'
      >;
    })[];
  };
  readonly transactions: readonly CancellationTransactionRead[];
  readonly user: null | Pick<
    typeof users.$inferSelect,
    'communicationEmail' | 'email'
  >;
};

interface CancellationSqlStatement {
  readonly parameters: readonly unknown[];
  readonly statement: string;
}

type CancellationTransactionCommand = 'BEGIN' | 'COMMIT' | 'ROLLBACK';

type CancellationTransactionRead = Pick<
  typeof transactions.$inferSelect,
  | 'amount'
  | 'appFee'
  | 'currency'
  | 'eventId'
  | 'id'
  | 'method'
  | 'status'
  | 'stripeAccountId'
  | 'stripeChargeId'
  | 'stripeCheckoutCancellationRequestedAt'
  | 'stripeCheckoutSessionId'
  | 'stripeFee'
  | 'stripeNetAmount'
  | 'stripePaymentIntentId'
  | 'targetUserId'
  | 'type'
>;

const cancellationTimestamp = (value: Date | null) => value;
const cancellationJsonTimestamp = (value: Date | null) =>
  value?.toISOString().replace('Z', '') ?? null;

const createCancellationRegistration = (
  overrides: Partial<CancellationRegistrationRead> = {},
): CancellationRegistrationRead => ({
  addonPurchases: [],
  checkInTime: null,
  event: {
    start: new Date(Date.now() + 24 * 60 * 60 * 1000),
    title: 'City tour',
  },
  eventId: 'event-1',
  guestCount: 0,
  id: 'registration-1',
  registrationOption: {
    cancellationDeadlineHoursBeforeStart: null,
    eventRegistrations: [],
    id: 'option-1',
    refundFeesOnCancellation: null,
  },
  registrationOptionId: 'option-1',
  status: 'CONFIRMED',
  transactions: [],
  user: {
    communicationEmail: 'attendee.contact@example.com',
    email: 'attendee@example.com',
  },
  userId: 'scanner-1',
  ...overrides,
});

const createCancellationTransaction = (
  overrides: Partial<CancellationTransactionRead> = {},
): CancellationTransactionRead => ({
  amount: 1000,
  appFee: null,
  currency: 'EUR',
  eventId: 'event-1',
  id: 'transaction-1',
  method: 'stripe',
  status: 'pending',
  stripeAccountId: 'acct_123',
  stripeChargeId: null,
  stripeCheckoutCancellationRequestedAt: null,
  stripeCheckoutSessionId: 'checkout-1',
  stripeFee: null,
  stripeNetAmount: null,
  stripePaymentIntentId: null,
  targetUserId: 'scanner-1',
  type: 'registration',
  ...overrides,
});

const cancellationRegistrationValues = (
  registration: CancellationRegistrationRead,
) => [
  cancellationTimestamp(registration.checkInTime),
  registration.eventId,
  registration.guestCount,
  registration.id,
  registration.registrationOptionId,
  registration.status,
  registration.userId,
  registration.addonPurchases.map((purchase) => ({ ...purchase })),
  {
    start: cancellationJsonTimestamp(registration.event.start),
    title: registration.event.title,
  },
  {
    ...registration.registrationOption,
    eventRegistrations: registration.registrationOption.eventRegistrations.map(
      (waitlisted) => ({ ...waitlisted }),
    ),
  },
  registration.transactions.map((transaction) => ({
    amount: transaction.amount,
    appFee: transaction.appFee,
    id: transaction.id,
    method: transaction.method,
    status: transaction.status,
    stripeAccountId: transaction.stripeAccountId,
    stripeChargeId: transaction.stripeChargeId,
    stripeCheckoutCancellationRequestedAt: cancellationJsonTimestamp(
      transaction.stripeCheckoutCancellationRequestedAt,
    ),
    stripeCheckoutSessionId: transaction.stripeCheckoutSessionId,
    stripeFee: transaction.stripeFee,
    stripeNetAmount: transaction.stripeNetAmount,
    stripePaymentIntentId: transaction.stripePaymentIntentId,
    type: transaction.type,
  })),
  registration.user,
];

const cancellationTransactionValues = (
  transaction: CancellationTransactionRead,
) => [
  transaction.amount,
  transaction.appFee,
  transaction.currency,
  transaction.eventId,
  transaction.id,
  transaction.method,
  transaction.status,
  transaction.stripeAccountId,
  transaction.stripeChargeId,
  cancellationTimestamp(transaction.stripeCheckoutCancellationRequestedAt),
  transaction.stripeCheckoutSessionId,
  transaction.stripeFee,
  transaction.stripeNetAmount,
  transaction.stripePaymentIntentId,
  transaction.targetUserId,
  transaction.type,
];

type CancellationQueryScope =
  | {
      readonly eventId: string;
      readonly kind: 'organizer';
      readonly userId: string;
    }
  | { readonly kind: 'participant'; readonly userId: string }
  | { readonly kind: 'tenant' };

const expectCancellationOwnerQuery = ({
  expiredCheckout = false,
  parameters,
  registrationId,
  scope,
  statement,
}: CancellationSqlStatement & {
  readonly expiredCheckout?: boolean;
  readonly registrationId: string;
  readonly scope: CancellationQueryScope;
}) => {
  const relationParameters = [1, 1, 'WAITLIST', tenant.id, 1, 1];
  switch (scope.kind) {
    case 'organizer': {
      if (expiredCheckout)
        throw new Error(
          'Organizer Checkout replay has no fixture in this suite',
        );
      expect(
        statement.endsWith(
          ` where (("d0"."${eventRegistrations.eventId.name}" = $7) and ("d0"."${eventRegistrations.id.name}" = $8) and (not ("d0"."${eventRegistrations.status.name}" = $9)) and ("d0"."${eventRegistrations.tenantId.name}" = $10) and ("d0"."${eventRegistrations.userId.name}" = $11)) limit $12`,
        ),
      ).toBe(true);
      expect(parameters).toEqual([
        ...relationParameters,
        scope.eventId,
        registrationId,
        'CANCELLED',
        tenant.id,
        scope.userId,
        1,
      ]);
      return;
    }
    case 'participant': {
      if (expiredCheckout) {
        expect(
          statement.endsWith(
            ` where (("d0"."${eventRegistrations.id.name}" = $7) and ("d0"."${eventRegistrations.tenantId.name}" = $8) and ("d0"."${eventRegistrations.userId.name}" = $9)) limit $10`,
          ),
        ).toBe(true);
        expect(parameters).toEqual([
          ...relationParameters,
          registrationId,
          tenant.id,
          scope.userId,
          1,
        ]);
      } else {
        expect(
          statement.endsWith(
            ` where (("d0"."${eventRegistrations.id.name}" = $7) and (not ("d0"."${eventRegistrations.status.name}" = $8)) and ("d0"."${eventRegistrations.tenantId.name}" = $9) and ("d0"."${eventRegistrations.userId.name}" = $10)) limit $11`,
          ),
        ).toBe(true);
        expect(parameters).toEqual([
          ...relationParameters,
          registrationId,
          'CANCELLED',
          tenant.id,
          scope.userId,
          1,
        ]);
      }
      return;
    }
    case 'tenant': {
      if (expiredCheckout)
        throw new Error('Tenant Checkout replay has no fixture in this suite');
      expect(
        statement.endsWith(
          ` where (("d0"."${eventRegistrations.id.name}" = $7) and (not ("d0"."${eventRegistrations.status.name}" = $8)) and ("d0"."${eventRegistrations.tenantId.name}" = $9)) limit $10`,
        ),
      ).toBe(true);
      expect(parameters).toEqual([
        ...relationParameters,
        registrationId,
        'CANCELLED',
        tenant.id,
        1,
      ]);
    }
  }
};

const expectCancellationOwnerLock = ({
  parameters,
  registrationId,
  scope,
  statement,
}: CancellationSqlStatement & {
  readonly registrationId: string;
  readonly scope: CancellationQueryScope;
}) => {
  const table = getTableName(eventRegistrations);
  switch (scope.kind) {
    case 'organizer': {
      expect(
        statement.endsWith(
          ` where (("${table}"."${eventRegistrations.id.name}" = $1) and ("${table}"."${eventRegistrations.tenantId.name}" = $2) and ("${table}"."${eventRegistrations.eventId.name}" = $3) and ("${table}"."${eventRegistrations.userId.name}" = $4)) for update`,
        ),
      ).toBe(true);
      expect(parameters).toEqual([
        registrationId,
        tenant.id,
        scope.eventId,
        scope.userId,
      ]);
      return;
    }
    case 'participant': {
      expect(
        statement.endsWith(
          ` where (("${table}"."${eventRegistrations.id.name}" = $1) and ("${table}"."${eventRegistrations.tenantId.name}" = $2) and ("${table}"."${eventRegistrations.userId.name}" = $3)) for update`,
        ),
      ).toBe(true);
      expect(parameters).toEqual([registrationId, tenant.id, scope.userId]);
      return;
    }
    case 'tenant': {
      expect(
        statement.endsWith(
          ` where (("${table}"."${eventRegistrations.id.name}" = $1) and ("${table}"."${eventRegistrations.tenantId.name}" = $2)) for update`,
        ),
      ).toBe(true);
      expect(parameters).toEqual([registrationId, tenant.id]);
    }
  }
};

const readCancellationPreflight = ({
  activeTransferId,
  expiredCheckout = false,
  organizer = false,
  parameters,
  registration,
  scope,
  statement,
}: CancellationSqlStatement & {
  readonly activeTransferId?: string;
  readonly expiredCheckout?: boolean;
  readonly organizer?: boolean;
  readonly registration: CancellationRegistrationRead;
  readonly scope: CancellationQueryScope;
}) => {
  if (!statement.startsWith('select ') || statement.includes(' for update')) {
    return;
  }
  if (statement.includes(` from "${getTableName(registrationTransfers)}"`)) {
    // Only the open/Checkout ownership handoff blocks cancellation. A completed
    // transfer whose previous-owner refund is pending or failed must not.
    expect(parameters).toEqual([
      registration.id,
      'open',
      'checkout_pending',
      tenant.id,
      1,
    ]);
    expect(
      statement.endsWith(
        ` where ((("d0"."${registrationTransfers.status.name}" <> 'open' OR "d0"."${registrationTransfers.expiresAt.name}" > statement_timestamp())) and ("d0"."${registrationTransfers.sourceRegistrationId.name}" = $1) and ("d0"."${registrationTransfers.status.name}" in ($2, $3)) and ("d0"."${registrationTransfers.tenantId.name}" = $4)) limit $5`,
      ),
    ).toBe(true);
    return activeTransferId ? [[activeTransferId]] : [];
  }
  if (!statement.includes(` from "${getTableName(eventRegistrations)}"`)) {
    return;
  }
  if (
    statement.includes(
      `"${eventRegistrationOptions.organizingRegistration.name}"`,
    )
  ) {
    expect(parameters).toEqual([
      1,
      registration.eventId,
      'CONFIRMED',
      tenant.id,
      'scanner-1',
    ]);
    expect(
      statement.endsWith(
        ` where (("d0"."${eventRegistrations.eventId.name}" = $2) and ("d0"."${eventRegistrations.status.name}" = $3) and ("d0"."${eventRegistrations.tenantId.name}" = $4) and ("d0"."${eventRegistrations.userId.name}" = $5))`,
      ),
    ).toBe(true);
    return organizer
      ? [['organizer-registration-1', { organizingRegistration: true }]]
      : [];
  }
  if (statement.includes(`"${eventRegistrations.checkInTime.name}"`)) {
    expectCancellationOwnerQuery({
      expiredCheckout,
      parameters,
      registrationId: registration.id,
      scope,
      statement,
    });
    return [cancellationRegistrationValues(registration)];
  }
  expect(parameters).toEqual([registration.id, tenant.id, 1]);
  expect(
    statement.endsWith(
      ` where (("d0"."${eventRegistrations.id.name}" = $1) and ("d0"."${eventRegistrations.tenantId.name}" = $2)) limit $3`,
    ),
  ).toBe(true);
  return [[registration.eventId]];
};

const readCancellationLock = ({
  activeTransfer,
  lockedRegistration,
  lockedTransactions,
  parameters,
  scope,
  statement,
}: CancellationSqlStatement & {
  readonly activeTransfer?: Pick<
    typeof registrationTransfers.$inferSelect,
    'expiresAt' | 'id' | 'status'
  >;
  readonly lockedRegistration: CancellationLockedRegistration;
  readonly lockedTransactions: readonly CancellationTransactionRead[];
  readonly scope: CancellationQueryScope;
}) => {
  if (!statement.startsWith('select ') || !statement.includes(' for update')) {
    return;
  }
  if (statement.includes(` from "${getTableName(eventRegistrations)}"`)) {
    expectCancellationOwnerLock({
      parameters,
      registrationId: lockedRegistration.id,
      scope,
      statement,
    });
    return [
      [
        cancellationTimestamp(lockedRegistration.checkInTime),
        lockedRegistration.eventId,
        lockedRegistration.guestCount,
        lockedRegistration.id,
        lockedRegistration.registrationOptionId,
        lockedRegistration.status,
        lockedRegistration.userId,
      ],
    ];
  }
  if (statement.includes(` from "${getTableName(registrationTransfers)}"`)) {
    expect(parameters).toEqual([
      tenant.id,
      lockedRegistration.id,
      'open',
      'checkout_pending',
    ]);
    expect(
      statement.startsWith(
        `select "${registrationTransfers.expiresAt.name}", "${registrationTransfers.id.name}", "${registrationTransfers.status.name}" from "${getTableName(registrationTransfers)}"`,
      ),
    ).toBe(true);
    expect(
      statement.endsWith(
        ` where (("${getTableName(registrationTransfers)}"."${registrationTransfers.tenantId.name}" = $1) and ("${getTableName(registrationTransfers)}"."${registrationTransfers.sourceRegistrationId.name}" = $2) and ("${getTableName(registrationTransfers)}"."${registrationTransfers.status.name}" in ($3, $4))) for update`,
      ),
    ).toBe(true);
    return activeTransfer
      ? [
          [
            cancellationTimestamp(activeTransfer.expiresAt),
            activeTransfer.id,
            activeTransfer.status,
          ],
        ]
      : [];
  }
  if (statement.includes(` from "${getTableName(transactions)}"`)) {
    expect(parameters).toEqual([
      tenant.id,
      lockedRegistration.id,
      'addon',
      'registration',
    ]);
    expect(statement).toContain('order by');
    return lockedTransactions.map((row) => cancellationTransactionValues(row));
  }
  return;
};

const createCancellationReadDatabase = ({
  activeTransferId,
  organizer,
  registration = createCancellationRegistration(),
  scope = { kind: 'participant', userId: 'scanner-1' },
}: {
  readonly activeTransferId?: string;
  readonly organizer?: boolean;
  readonly registration?: CancellationRegistrationRead;
  readonly scope?: CancellationQueryScope;
} = {}) => {
  const queries: CancellationSqlStatement[] = [];
  const transactionCommands: CancellationTransactionCommand[] = [];
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        queries.push({ parameters, statement });
        const rows = readCancellationPreflight({
          ...(activeTransferId && { activeTransferId }),
          ...(organizer !== undefined && { organizer }),
          parameters,
          registration,
          scope,
          statement,
        });
        if (rows !== undefined) return rows;
        throw new Error(`Unexpected cancellation preflight SQL: ${statement}`);
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        transactionCommands.push(command);
        throw new Error(
          'A preflight cancellation must not start a transaction',
        );
      }),
  });
  return { databaseLayer, queries, transactionCommands };
};

const createCancellationLockConflictDatabase = ({
  activeTransfer,
  lockedRegistration,
  lockedTransactions = [],
  registration,
  scope = { kind: 'participant', userId: 'scanner-1' },
}: {
  readonly activeTransfer?: Pick<
    typeof registrationTransfers.$inferSelect,
    'expiresAt' | 'id' | 'status'
  >;
  readonly lockedRegistration: CancellationLockedRegistration;
  readonly lockedTransactions?: readonly CancellationTransactionRead[];
  readonly registration: CancellationRegistrationRead;
  readonly scope?: CancellationQueryScope;
}) => {
  const queries: CancellationSqlStatement[] = [];
  const transactionCommands: CancellationTransactionCommand[] = [];
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        queries.push({ parameters, statement });
        const preflightRows = readCancellationPreflight({
          parameters,
          registration,
          scope,
          statement,
        });
        if (preflightRows !== undefined) return preflightRows;
        const lockedRows = readCancellationLock({
          ...(activeTransfer && { activeTransfer }),
          lockedRegistration,
          lockedTransactions,
          parameters,
          scope,
          statement,
        });
        if (lockedRows !== undefined) return lockedRows;
        throw new Error(`Unexpected cancellation conflict SQL: ${statement}`);
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        transactionCommands.push(command);
      }),
  });
  return { databaseLayer, queries, transactionCommands };
};

const createFreeCancellationDatabase = ({
  cancellationDeadlineHoursBeforeStart = 0,
  organizer = false,
  registration = createCancellationRegistration(),
  scope = { kind: 'participant', userId: 'scanner-1' },
}: {
  readonly cancellationDeadlineHoursBeforeStart?: number;
  readonly organizer?: boolean;
  readonly registration?: CancellationRegistrationRead;
  readonly scope?: CancellationQueryScope;
} = {}) => {
  const queries: CancellationSqlStatement[] = [];
  const writes: CancellationSqlStatement[] = [];
  const insertedEmails: Pick<
    typeof emailOutbox.$inferInsert,
    'html' | 'idempotencyKey' | 'kind' | 'text' | 'toEmail'
  >[] = [];
  const transactionCommands: CancellationTransactionCommand[] = [];
  let transactionOpen = false;
  const acquisition: typeof registrationAcquisitions.$inferSelect = {
    acquiredAt: new Date('2026-07-10T12:00:00.000Z'),
    eventId: registration.eventId,
    id: `acquisition-${registration.id}`,
    kind: 'initial',
    operationKey: `initial-registration:${registration.id}`,
    ordinal: 0,
    ownerUserId: registration.userId,
    previousAcquisitionId: null,
    registrationId: registration.id,
    spotCount: registration.guestCount + 1,
    tenantId: tenant.id,
    transferId: null,
  };
  const component: typeof registrationAcquisitionComponents.$inferSelect = {
    acquiredAt: acquisition.acquiredAt,
    acquisitionId: acquisition.id,
    acquisitionPaymentId: null,
    allocationKey: 'registration',
    applicationFeeAmount: 0,
    baseAmount: 0,
    currency: 'EUR',
    eventId: registration.eventId,
    grossAmount: 0,
    id: 'acquisition-component-registration',
    kind: 'registration',
    netAmount: 0,
    purchaseId: null,
    purchaseLotId: null,
    quantity: registration.guestCount + 1,
    registrationId: registration.id,
    stripeFeeAmount: 0,
    taxAmount: 0,
    taxRateDisplayName: null,
    taxRateInclusive: null,
    taxRatePercentage: null,
    tenantId: tenant.id,
  };
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        queries.push({ parameters, statement });
        const preflightRows = readCancellationPreflight({
          organizer,
          parameters,
          registration,
          scope,
          statement,
        });
        if (preflightRows !== undefined) return preflightRows;
        expect(transactionOpen).toBe(true);
        const lockedRows = readCancellationLock({
          lockedRegistration: registration,
          lockedTransactions: [],
          parameters,
          scope,
          statement,
        });
        if (lockedRows !== undefined) return lockedRows;
        if (
          statement.startsWith('select ') &&
          statement.includes(' for update')
        ) {
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitions)}"`,
            )
          ) {
            expect(registration.status).toBe('CONFIRMED');
            expect(parameters).toEqual([tenant.id, registration.id, 1]);
            return [
              [
                cancellationTimestamp(acquisition.acquiredAt),
                acquisition.eventId,
                acquisition.id,
                acquisition.kind,
                acquisition.operationKey,
                acquisition.ordinal,
                acquisition.ownerUserId,
                acquisition.previousAcquisitionId,
                acquisition.registrationId,
                acquisition.spotCount,
                acquisition.tenantId,
                acquisition.transferId,
              ],
            ];
          }
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitionPayments)}"`,
            )
          ) {
            expect(parameters).toEqual([acquisition.id]);
            return [];
          }
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitionComponents)}"`,
            )
          ) {
            expect(parameters).toEqual([acquisition.id]);
            return [
              [
                cancellationTimestamp(component.acquiredAt),
                component.acquisitionId,
                component.acquisitionPaymentId,
                component.allocationKey,
                component.applicationFeeAmount,
                component.baseAmount,
                component.currency,
                component.eventId,
                component.grossAmount,
                component.id,
                component.kind,
                component.netAmount,
                component.purchaseId,
                component.purchaseLotId,
                component.quantity,
                component.registrationId,
                component.stripeFeeAmount,
                component.taxAmount,
                component.taxRateDisplayName,
                component.taxRateInclusive,
                component.taxRatePercentage,
                component.tenantId,
              ],
            ];
          }
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationAddonPurchases)}"`,
            )
          ) {
            expect(parameters).toEqual(
              statement.includes(
                `"${eventRegistrationAddonPurchases.eventId.name}" =`,
              )
                ? [registration.id, registration.eventId, tenant.id]
                : [registration.id, tenant.id],
            );
            return [];
          }
          if (statement.includes(` from "${getTableName(tenants)}"`)) {
            expect(parameters).toEqual([tenant.id]);
            return [[cancellationDeadlineHoursBeforeStart, true]];
          }
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationOptions)}"`,
            )
          ) {
            expect(parameters).toEqual([
              registration.registrationOptionId,
              registration.eventId,
            ]);
            return [
              [
                registration.registrationOption
                  .cancellationDeadlineHoursBeforeStart,
                false,
                false,
                registration.registrationOption.refundFeesOnCancellation,
              ],
            ];
          }
        }
        if (
          statement.startsWith(`update "${getTableName(eventRegistrations)}"`)
        ) {
          expect(parameters).toEqual([
            expect.any(String),
            'CANCELLED',
            registration.id,
            tenant.id,
            registration.status,
            registration.userId,
          ]);
          expect(statement).toContain('returning "id"');
          writes.push({ parameters, statement });
          return [[registration.id]];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationOptions)}"`,
          )
        ) {
          const spots = registration.guestCount + 1;
          if (registration.status === 'CONFIRMED') {
            expect(statement).toContain(
              `"${eventRegistrationOptions.confirmedSpots.name}" - $1`,
            );
            expect(parameters).toEqual([
              spots,
              expect.any(String),
              registration.registrationOptionId,
              spots,
            ]);
          } else if (registration.status === 'WAITLIST') {
            expect(statement).toContain(
              `"${eventRegistrationOptions.waitlistSpots.name}" - $2`,
            );
            expect(parameters).toEqual([
              expect.any(String),
              spots,
              registration.registrationOptionId,
              spots,
            ]);
          } else {
            throw new Error(
              'An unpaid manual application cannot release reserved spots',
            );
          }
          expect(statement).toContain(' >= ');
          expect(statement).toContain('returning "id"');
          writes.push({ parameters, statement });
          return [[registration.registrationOptionId]];
        }
        if (
          statement.startsWith(`insert into "${getTableName(emailOutbox)}"`)
        ) {
          const [
            id,
            tenantId,
            html,
            idempotencyKey,
            kind,
            replyToEmail,
            replyToName,
            subject,
            text,
            toEmail,
          ] = parameters;
          if (
            parameters.length !== 10 ||
            typeof id !== 'string' ||
            tenantId !== tenant.id ||
            typeof html !== 'string' ||
            typeof idempotencyKey !== 'string' ||
            (kind !== 'registrationCancelled' &&
              kind !== 'waitlistSpotAvailable') ||
            replyToEmail !== tenant.emailSenderEmail ||
            replyToName !== tenant.emailSenderName ||
            typeof subject !== 'string' ||
            typeof text !== 'string' ||
            typeof toEmail !== 'string'
          )
            throw new Error('Unexpected cancellation email SQL parameters');
          expect(statement).toContain(
            `on conflict ("${emailOutbox.idempotencyKey.name}") do nothing`,
          );
          insertedEmails.push({ html, idempotencyKey, kind, text, toEmail });
          writes.push({ parameters, statement });
          return [];
        }
        throw new Error(`Unexpected free cancellation SQL: ${statement}`);
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        transactionCommands.push(command);
        transactionOpen = command === 'BEGIN';
      }),
  });
  return {
    databaseLayer,
    insertedEmails,
    queries,
    transactionCommands,
    writes,
  };
};

const createPendingCancellationDatabase = ({
  cancelledBeforeFinalizationLock = false,
  guestCount = 0,
  pendingTransaction = createCancellationTransaction(),
}: {
  readonly cancelledBeforeFinalizationLock?: boolean;
  readonly guestCount?: number;
  readonly pendingTransaction?: CancellationTransactionRead;
} = {}) => {
  const registration = createCancellationRegistration({
    guestCount,
    status: 'PENDING',
    transactions: [pendingTransaction],
  });
  const scope: CancellationQueryScope = {
    kind: 'participant',
    userId: 'scanner-1',
  };
  const lifecycle: string[] = [];
  const transactionCommands: CancellationTransactionCommand[] = [];
  const writes: (CancellationSqlStatement & {
    readonly transaction: number;
  })[] = [];
  let transactionNumber = 0;
  let transactionOpen = false;
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        const preflightRows = readCancellationPreflight({
          expiredCheckout: transactionNumber > 0,
          parameters,
          registration,
          scope,
          statement,
        });
        if (preflightRows !== undefined) return preflightRows;
        expect(transactionOpen).toBe(true);
        const alreadyCancelled =
          cancelledBeforeFinalizationLock && transactionNumber === 2;
        const lockedRegistration: CancellationLockedRegistration = {
          ...registration,
          status: alreadyCancelled ? 'CANCELLED' : 'PENDING',
        };
        const lockedTransaction: CancellationTransactionRead = {
          ...pendingTransaction,
          status: alreadyCancelled ? 'cancelled' : pendingTransaction.status,
        };
        const lockedRows = readCancellationLock({
          lockedRegistration,
          lockedTransactions: [lockedTransaction],
          parameters,
          scope,
          statement,
        });
        if (lockedRows !== undefined) return lockedRows;
        if (statement.startsWith(`update "${getTableName(transactions)}"`)) {
          if (
            statement.includes(
              `"${transactions.stripeCheckoutCancellationRequestedAt.name}" =`,
            )
          ) {
            const requestedAt = parameters[1];
            if (
              typeof requestedAt !== 'string' ||
              !Number.isFinite(Date.parse(requestedAt))
            ) {
              throw new TypeError(
                'Cancellation request timestamp must be a PostgreSQL timestamp parameter',
              );
            }
            expect(transactionNumber).toBe(1);
            expect(parameters).toEqual([
              expect.any(String),
              requestedAt,
              pendingTransaction.id,
              tenant.id,
              registration.id,
              'stripe',
              'pending',
              pendingTransaction.stripeCheckoutSessionId,
              'registration',
            ]);
            expect(statement).toContain(
              `"${transactions.stripeCheckoutCancellationRequestedAt.name}" is null`,
            );
            pendingTransaction.stripeCheckoutCancellationRequestedAt = new Date(
              requestedAt,
            );
            lifecycle.push('mark-cancellation');
          } else if (statement.includes('"status" =')) {
            expect(transactionNumber).toBe(2);
            expect(parameters).toEqual([
              expect.any(String),
              'cancelled',
              pendingTransaction.id,
              registration.id,
              'stripe',
              pendingTransaction.stripeAccountId,
              pendingTransaction.stripeCheckoutSessionId,
              tenant.id,
              'pending',
              'registration',
            ]);
            expect(statement).toContain(
              `"${transactions.stripeCheckoutCancellationRequestedAt.name}" is not null`,
            );
            lifecycle.push('cancel-payment');
          } else {
            throw new Error(
              `Unexpected pending cancellation payment update: ${statement}`,
            );
          }
          expect(statement).toContain('returning "id"');
          writes.push({
            parameters,
            statement,
            transaction: transactionNumber,
          });
          return [[pendingTransaction.id]];
        }
        if (
          statement.startsWith('select ') &&
          statement.includes(' for update')
        ) {
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationAddonPurchases)}"`,
            )
          ) {
            expect(parameters).toEqual(
              statement.includes(
                `"${eventRegistrationAddonPurchases.eventId.name}" =`,
              )
                ? [registration.id, registration.eventId, tenant.id]
                : [registration.id, tenant.id],
            );
            return [];
          }
          if (statement.includes(` from "${getTableName(tenants)}"`)) {
            expect(parameters).toEqual([tenant.id]);
            return [[0, true]];
          }
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationOptions)}"`,
            )
          ) {
            expect(parameters).toEqual([
              registration.registrationOptionId,
              registration.eventId,
            ]);
            return [[null, true, false, null]];
          }
        }
        if (
          statement.startsWith(`update "${getTableName(eventRegistrations)}"`)
        ) {
          expect(transactionNumber).toBe(2);
          expect(parameters).toEqual([
            expect.any(String),
            'CANCELLED',
            registration.id,
            tenant.id,
            'PENDING',
            registration.userId,
          ]);
          expect(statement).toContain('returning "id"');
          writes.push({
            parameters,
            statement,
            transaction: transactionNumber,
          });
          lifecycle.push('cancel-registration');
          return [[registration.id]];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationOptions)}"`,
          )
        ) {
          expect(transactionNumber).toBe(2);
          const spots = guestCount + 1;
          expect(statement).toContain(
            `"${eventRegistrationOptions.reservedSpots.name}" - $1`,
          );
          expect(statement).toContain(' >= ');
          expect(statement).toContain('returning "id"');
          expect(parameters).toEqual([
            spots,
            expect.any(String),
            registration.registrationOptionId,
            spots,
          ]);
          writes.push({
            parameters,
            statement,
            transaction: transactionNumber,
          });
          lifecycle.push('release-reservation');
          return [[registration.registrationOptionId]];
        }
        if (
          statement.startsWith(`insert into "${getTableName(emailOutbox)}"`)
        ) {
          expect(transactionNumber).toBe(2);
          expect(statement).toContain(
            `on conflict ("${emailOutbox.idempotencyKey.name}") do nothing`,
          );
          expect(parameters).toEqual([
            expect.any(String),
            tenant.id,
            expect.any(String),
            `registration-cancelled/${tenant.id}/${registration.id}`,
            'registrationCancelled',
            tenant.emailSenderEmail,
            tenant.emailSenderName,
            expect.any(String),
            expect.any(String),
            'attendee.contact@example.com',
          ]);
          writes.push({
            parameters,
            statement,
            transaction: transactionNumber,
          });
          lifecycle.push('queue-cancellation-email');
          return [];
        }
        throw new Error(`Unexpected pending cancellation SQL: ${statement}`);
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        transactionCommands.push(command);
        lifecycle.push(command);
        transactionOpen = command === 'BEGIN';
        if (command === 'BEGIN') transactionNumber++;
      }),
  });
  return {
    databaseLayer,
    lifecycle,
    pendingTransaction,
    transactionCommands,
    writes,
  };
};

const createPaidCancellationDatabase = ({
  mode = 'registration',
  organizerAction,
  refundFeesOnCancellation = true,
  settlement = mode === 'addon'
    ? { appFee: 100, stripeFee: 50, stripeNetAmount: 850 }
    : { appFee: 250, stripeFee: 75, stripeNetAmount: 2175 },
}: {
  readonly mode?: 'addon' | 'invalidCash' | 'registration';
  readonly organizerAction?: 'cancel' | 'remove';
  readonly refundFeesOnCancellation?: boolean;
  readonly settlement?: Pick<
    typeof transactions.$inferSelect,
    'appFee' | 'stripeFee' | 'stripeNetAmount'
  >;
} = {}) => {
  if (
    settlement.appFee === null ||
    settlement.stripeFee === null ||
    settlement.stripeNetAmount === null
  ) {
    throw new Error(
      'A paid cancellation fixture requires finalized settlement amounts',
    );
  }
  const addon = mode === 'addon';
  const organizerRemoval = organizerAction === 'remove';
  const scope: CancellationQueryScope =
    mode === 'invalidCash'
      ? { kind: 'participant', userId: 'scanner-1' }
      : organizerAction
        ? { eventId: 'event-1', kind: 'organizer', userId: 'attendee-1' }
        : { kind: 'tenant' };
  const sourceTransaction = createCancellationTransaction({
    amount: addon ? 1000 : 2500,
    appFee: settlement.appFee,
    id: addon ? 'addon-transaction-1' : 'transaction-1',
    method: mode === 'invalidCash' ? 'cash' : 'stripe',
    status: 'successful',
    stripeAccountId: 'acct_persisted',
    stripeChargeId: addon ? 'ch_addon' : 'ch_123',
    stripeCheckoutSessionId: addon ? 'checkout-addon-1' : 'checkout-1',
    stripeFee: settlement.stripeFee,
    stripeNetAmount: settlement.stripeNetAmount,
    stripePaymentIntentId: addon ? 'pi_addon' : 'pi_123',
    targetUserId: mode === 'invalidCash' ? 'scanner-1' : 'attendee-1',
    type: addon ? 'addon' : 'registration',
  });
  const registration = createCancellationRegistration({
    addonPurchases: addon
      ? [{ addonId: 'addon-1', purchasedQuantity: 4, quantity: 4 }]
      : [],
    guestCount: addon ? 0 : 1,
    transactions: [sourceTransaction],
    userId: mode === 'invalidCash' ? 'scanner-1' : 'attendee-1',
  });
  const acquiredAt = new Date('2026-07-10T12:00:00.000Z');
  const acquisition: typeof registrationAcquisitions.$inferSelect = {
    acquiredAt,
    eventId: registration.eventId,
    id: `acquisition-${registration.id}`,
    kind: 'initial',
    operationKey: `initial-registration:${registration.id}`,
    ordinal: 0,
    ownerUserId: registration.userId,
    previousAcquisitionId: null,
    registrationId: registration.id,
    spotCount: registration.guestCount + 1,
    tenantId: tenant.id,
    transferId: null,
  };
  const payment: typeof registrationAcquisitionPayments.$inferSelect = {
    acquisitionId: acquisition.id,
    attachedAt: acquiredAt,
    eventId: registration.eventId,
    id: 'acquisition-payment-1',
    registrationId: registration.id,
    tenantId: tenant.id,
    transactionId: sourceTransaction.id,
  };
  const registrationComponent: typeof registrationAcquisitionComponents.$inferSelect =
    {
      acquiredAt,
      acquisitionId: acquisition.id,
      acquisitionPaymentId: addon ? null : payment.id,
      allocationKey: 'registration',
      applicationFeeAmount: addon ? 0 : settlement.appFee,
      baseAmount: addon ? 0 : sourceTransaction.amount,
      currency: 'EUR',
      eventId: registration.eventId,
      grossAmount: addon ? 0 : sourceTransaction.amount,
      id: 'acquisition-component-registration',
      kind: 'registration',
      netAmount: addon ? 0 : settlement.stripeNetAmount,
      purchaseId: null,
      purchaseLotId: null,
      quantity: registration.guestCount + 1,
      registrationId: registration.id,
      stripeFeeAmount: addon ? 0 : settlement.stripeFee,
      taxAmount: 0,
      taxRateDisplayName: null,
      taxRateInclusive: null,
      taxRatePercentage: null,
      tenantId: tenant.id,
    };
  const purchase: typeof eventRegistrationAddonPurchases.$inferSelect = {
    addonId: 'addon-1',
    cancelledQuantity: 0,
    createdAt: acquiredAt,
    eventId: registration.eventId,
    id: 'purchase-1',
    includedQuantity: 0,
    purchasedQuantity: 4,
    quantity: 4,
    redeemedQuantity: 1,
    refundAllocatedPurchasedQuantity: 0,
    registrationId: registration.id,
    registrationOptionId: registration.registrationOptionId,
    taxRateDisplayName: null,
    taxRateInclusive: null,
    taxRatePercentage: null,
    tenantId: tenant.id,
    unitPrice: 250,
    updatedAt: acquiredAt,
  };
  const lot: typeof eventRegistrationAddonPurchaseLots.$inferSelect = {
    applicationFeeAmount: settlement.appFee,
    baseAmount: 1000,
    cancelledQuantity: 0,
    createdAt: acquiredAt,
    currency: 'EUR',
    eventId: registration.eventId,
    grossAmount: 1000,
    id: 'lot-1',
    netAmount: settlement.stripeNetAmount,
    paymentAllocationFinalizedAt: acquiredAt,
    purchaseId: purchase.id,
    quantity: 4,
    redeemedQuantity: 1,
    refundAllocatedApplicationFeeAmount: 0,
    refundAllocatedGrossAmount: 0,
    refundAllocatedNetAmount: 0,
    refundAllocatedQuantity: 0,
    registrationId: registration.id,
    registrationOptionId: registration.registrationOptionId,
    sourceLineKey: 'addon:purchase-1',
    sourceTransactionId: sourceTransaction.id,
    stripeFeeAmount: settlement.stripeFee,
    taxAmount: 0,
    taxRateDisplayName: null,
    taxRateInclusive: null,
    taxRatePercentage: null,
    tenantId: tenant.id,
    unitPrice: 250,
    updatedAt: acquiredAt,
  };
  const addonComponent: typeof registrationAcquisitionComponents.$inferSelect =
    {
      ...registrationComponent,
      acquisitionPaymentId: payment.id,
      allocationKey: `addon-lot:${lot.id}`,
      applicationFeeAmount: settlement.appFee,
      baseAmount: 1000,
      grossAmount: 1000,
      id: 'acquisition-component-addon-1',
      kind: 'addon_lot',
      netAmount: settlement.stripeNetAmount,
      purchaseId: purchase.id,
      purchaseLotId: lot.id,
      quantity: 4,
      stripeFeeAmount: settlement.stripeFee,
    };
  const components = addon
    ? [registrationComponent, addonComponent]
    : [registrationComponent];
  const refundClaims: CancellationSqlStatement[] = [];
  const refundAllocations: CancellationSqlStatement[] = [];
  const writes: CancellationSqlStatement[] = [];
  const transactionCommands: CancellationTransactionCommand[] = [];
  let transactionNumber = 0;
  let transactionOpen = false;
  let fulfillmentEventId: string | undefined;
  let refundClaimId: string | undefined;
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        if (
          organizerRemoval &&
          statement.includes(
            ` from "${getTableName(eventRegistrations)}" as "d0"`,
          ) &&
          statement.includes(
            `"${eventRegistrationOptions.organizingRegistration.name}"`,
          )
        ) {
          expect(parameters).toEqual([
            1,
            registration.eventId,
            registration.id,
            tenant.id,
            registration.userId,
            1,
          ]);
          return [
            [
              registration.id,
              registration.status,
              { organizingRegistration: true },
            ],
          ];
        }
        const preflightRows = readCancellationPreflight({
          parameters,
          registration,
          scope,
          statement,
        });
        if (preflightRows !== undefined) return preflightRows;
        expect(transactionOpen).toBe(true);
        if (organizerRemoval && statement.includes(' for share')) {
          if (statement.includes(` from "${getTableName(eventInstances)}"`)) {
            expect(parameters).toEqual([registration.eventId, tenant.id]);
            return [[registration.event.start]];
          }
          if (statement.includes(` from "${getTableName(users)}"`)) {
            expect(parameters).toEqual([registration.userId]);
            // The member changed their contact address after preflight.
            return [['current.organizer@example.com', 'attendee@example.com']];
          }
        }
        if (
          statement.startsWith('select ') &&
          statement.includes(` from "${getTableName(transactions)}"`)
        ) {
          if (
            statement.includes(`"${transactions.eventRegistrationId.name}",`)
          ) {
            expect(statement).toContain(' for update');
            expect(parameters).toEqual([sourceTransaction.id, tenant.id]);
            return [
              [
                sourceTransaction.amount,
                sourceTransaction.currency,
                registration.eventId,
                registration.id,
                sourceTransaction.method,
                sourceTransaction.status,
                sourceTransaction.stripeAccountId,
                registration.userId,
                tenant.id,
                sourceTransaction.type,
              ],
            ];
          }
          if (!statement.includes(' for update')) {
            expect(parameters).toEqual(
              statement.includes('limit ')
                ? [
                    sourceTransaction.id,
                    `registration-cancellation:${registration.id}:${sourceTransaction.id}`,
                    tenant.id,
                    'refund',
                    1,
                  ]
                : [sourceTransaction.id, tenant.id, 'refund', 'cancelled'],
            );
            expect(statement).toContain(
              `"${transactions.stripeRefundApplicationFee.name}"`,
            );
            return [];
          }
        }
        const lockedRows = readCancellationLock({
          lockedRegistration: registration,
          lockedTransactions: [sourceTransaction],
          parameters,
          scope,
          statement,
        });
        if (lockedRows !== undefined) return lockedRows;
        if (
          statement.startsWith('select ') &&
          statement.includes(' for update')
        ) {
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitions)}"`,
            )
          ) {
            expect(parameters).toEqual([tenant.id, registration.id, 1]);
            return [
              [
                cancellationTimestamp(acquisition.acquiredAt),
                acquisition.eventId,
                acquisition.id,
                acquisition.kind,
                acquisition.operationKey,
                acquisition.ordinal,
                acquisition.ownerUserId,
                acquisition.previousAcquisitionId,
                acquisition.registrationId,
                acquisition.spotCount,
                acquisition.tenantId,
                acquisition.transferId,
              ],
            ];
          }
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitionPayments)}"`,
            )
          ) {
            expect(parameters).toEqual([acquisition.id]);
            return [
              [
                payment.acquisitionId,
                cancellationTimestamp(payment.attachedAt),
                payment.eventId,
                payment.id,
                payment.registrationId,
                payment.tenantId,
                payment.transactionId,
              ],
            ];
          }
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitionComponents)}"`,
            )
          ) {
            expect(parameters).toEqual([acquisition.id]);
            return components.map((component) => [
              cancellationTimestamp(component.acquiredAt),
              component.acquisitionId,
              component.acquisitionPaymentId,
              component.allocationKey,
              component.applicationFeeAmount,
              component.baseAmount,
              component.currency,
              component.eventId,
              component.grossAmount,
              component.id,
              component.kind,
              component.netAmount,
              component.purchaseId,
              component.purchaseLotId,
              component.quantity,
              component.registrationId,
              component.stripeFeeAmount,
              component.taxAmount,
              component.taxRateDisplayName,
              component.taxRateInclusive,
              component.taxRatePercentage,
              component.tenantId,
            ]);
          }
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationAddonPurchases)}"`,
            )
          ) {
            if (
              statement.startsWith(
                `select "${eventRegistrationAddonPurchases.id.name}" from `,
              )
            ) {
              expect(parameters).toEqual([registration.id, tenant.id]);
              return addon ? [[purchase.id]] : [];
            }
            expect(parameters).toEqual([
              registration.id,
              registration.eventId,
              tenant.id,
            ]);
            return addon
              ? [
                  [
                    purchase.addonId,
                    purchase.cancelledQuantity,
                    cancellationTimestamp(purchase.createdAt),
                    purchase.eventId,
                    purchase.id,
                    purchase.includedQuantity,
                    purchase.purchasedQuantity,
                    purchase.quantity,
                    purchase.redeemedQuantity,
                    purchase.refundAllocatedPurchasedQuantity,
                    purchase.registrationId,
                    purchase.registrationOptionId,
                    purchase.taxRateDisplayName,
                    purchase.taxRateInclusive,
                    purchase.taxRatePercentage,
                    purchase.tenantId,
                    purchase.unitPrice,
                    cancellationTimestamp(purchase.updatedAt),
                  ],
                ]
              : [];
          }
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationAddonPurchaseLots)}"`,
            )
          ) {
            expect(addon).toBe(true);
            expect(parameters).toEqual([purchase.id, tenant.id]);
            return [
              [
                lot.applicationFeeAmount,
                lot.baseAmount,
                lot.cancelledQuantity,
                cancellationTimestamp(lot.createdAt),
                lot.currency,
                lot.eventId,
                lot.grossAmount,
                lot.id,
                lot.netAmount,
                cancellationTimestamp(lot.paymentAllocationFinalizedAt),
                lot.purchaseId,
                lot.quantity,
                lot.redeemedQuantity,
                lot.refundAllocatedApplicationFeeAmount,
                lot.refundAllocatedGrossAmount,
                lot.refundAllocatedNetAmount,
                lot.refundAllocatedQuantity,
                lot.registrationId,
                lot.registrationOptionId,
                lot.sourceLineKey,
                lot.sourceTransactionId,
                lot.stripeFeeAmount,
                lot.taxAmount,
                lot.taxRateDisplayName,
                lot.taxRateInclusive,
                lot.taxRatePercentage,
                lot.tenantId,
                lot.unitPrice,
                cancellationTimestamp(lot.updatedAt),
              ],
            ];
          }
          if (statement.includes(` from "${getTableName(tenants)}"`)) {
            expect(parameters).toEqual([tenant.id]);
            return [[0, refundFeesOnCancellation]];
          }
          if (
            statement.includes(
              ` from "${getTableName(eventRegistrationOptions)}"`,
            )
          ) {
            expect(parameters).toEqual([
              registration.registrationOptionId,
              registration.eventId,
            ]);
            expect(statement).toContain(
              `"${eventRegistrationOptions.isPaid.name}"`,
            );
            return [
              [
                0,
                !addon,
                organizerAction !== undefined,
                refundFeesOnCancellation,
              ],
            ];
          }
          if (
            statement.includes(
              ` from "${getTableName(registrationAcquisitionRefundAllocations)}"`,
            )
          ) {
            expect(parameters).toEqual([acquisition.id, tenant.id]);
            return [];
          }
        }
        expect(mode).not.toBe('invalidCash');
        if (
          statement.startsWith(
            `insert into "${getTableName(eventRegistrationAddonFulfillmentEvents)}"`,
          )
        ) {
          const id = parameters[3];
          if (typeof id !== 'string')
            throw new Error('Missing cancellation fulfillment event ID');
          expect(parameters).toEqual([
            'user',
            'organizer-1',
            registration.eventId,
            id,
            `registration-cancel:${registration.id}:${purchase.id}`,
            purchase.id,
            3,
            'Sign-up ended by organizer',
            'no_monetary_refund_required',
            true,
            registration.id,
            tenant.id,
            'cancelled',
          ]);
          fulfillmentEventId = id;
          writes.push({ parameters, statement });
          return [];
        }
        if (
          statement.startsWith(
            `insert into "${getTableName(eventRegistrationAddonFulfillmentAllocations)}"`,
          )
        ) {
          expect(parameters).toEqual([
            fulfillmentEventId,
            purchase.id,
            lot.id,
            3,
            'purchased',
            tenant.id,
          ]);
          writes.push({ parameters, statement });
          return [];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationAddonPurchaseLots)}"`,
          )
        ) {
          expect(statement).toContain(
            `"${eventRegistrationAddonPurchaseLots.cancelledQuantity.name}" + $1`,
          );
          expect(parameters).toEqual([3, expect.any(String), lot.id]);
          writes.push({ parameters, statement });
          return [];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationAddonPurchases)}"`,
          )
        ) {
          expect(statement).toContain(
            `"${eventRegistrationAddonPurchases.cancelledQuantity.name}" + $1`,
          );
          expect(statement).toContain(' <= ');
          expect(parameters).toEqual([3, expect.any(String), purchase.id, 3]);
          writes.push({ parameters, statement });
          return [[purchase.id]];
        }
        if (statement.startsWith(`update "${getTableName(eventAddons)}"`)) {
          expect(statement).toContain(
            `"${eventAddons.totalAvailableQuantity.name}" + $1`,
          );
          expect(parameters).toEqual([
            3,
            expect.any(String),
            purchase.addonId,
            registration.eventId,
          ]);
          writes.push({ parameters, statement });
          return [[purchase.addonId]];
        }
        if (
          statement.startsWith(`update "${getTableName(eventRegistrations)}"`)
        ) {
          expect(parameters).toEqual([
            expect.any(String),
            'CANCELLED',
            registration.id,
            tenant.id,
            'CONFIRMED',
            registration.userId,
          ]);
          writes.push({ parameters, statement });
          return [[registration.id]];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationOptions)}"`,
          )
        ) {
          const spots = registration.guestCount + 1;
          expect(statement).toContain(
            `"${eventRegistrationOptions.confirmedSpots.name}" - $1`,
          );
          expect(parameters).toEqual([
            spots,
            expect.any(String),
            registration.registrationOptionId,
            spots,
          ]);
          writes.push({ parameters, statement });
          return [[registration.registrationOptionId]];
        }
        if (
          statement.startsWith(`insert into "${getTableName(transactions)}"`)
        ) {
          const id = parameters[0];
          if (typeof id !== 'string')
            throw new Error('Missing durable refund claim ID');
          expect(parameters).toHaveLength(18);
          expect(statement).toContain('on conflict do nothing');
          expect(statement).toContain('returning "id"');
          refundClaimId = id;
          expect(transactionNumber).toBe(1);
          refundClaims.push({ parameters, statement });
          writes.push({ parameters, statement });
          return [[id]];
        }
        if (
          statement.startsWith(
            `insert into "${getTableName(registrationAcquisitionRefundAllocations)}"`,
          )
        ) {
          expect(parameters).toHaveLength(19);
          refundAllocations.push({ parameters, statement });
          writes.push({ parameters, statement });
          return [];
        }
        if (
          statement.startsWith(
            `update "${getTableName(eventRegistrationAddonFulfillmentEvents)}"`,
          )
        ) {
          expect(parameters).toEqual([
            refundClaimId ? 'claims_created' : 'no_monetary_refund_required',
            fulfillmentEventId,
          ]);
          writes.push({ parameters, statement });
          return [];
        }
        if (
          statement.startsWith(`insert into "${getTableName(emailOutbox)}"`)
        ) {
          expect(transactionNumber).toBe(1);
          expect(parameters).toEqual([
            expect.any(String),
            tenant.id,
            expect.any(String),
            `registration-cancelled/${tenant.id}/${registration.id}`,
            'registrationCancelled',
            tenant.emailSenderEmail,
            tenant.emailSenderName,
            expect.any(String),
            expect.any(String),
            organizerRemoval
              ? 'current.organizer@example.com'
              : 'attendee.contact@example.com',
          ]);
          expect(statement).toContain(
            `on conflict ("${emailOutbox.idempotencyKey.name}") do nothing`,
          );
          writes.push({ parameters, statement });
          return [];
        }
        if (statement.startsWith(`update "${getTableName(transactions)}"`)) {
          expect(transactionNumber).toBe(2);
          expect(statement).toContain(
            `"${transactions.stripeRefundClaimLeaseId.name}" =`,
          );
          expect(parameters).toContain(refundClaimId);
          // This newly queued claim is not acquired by the immediate processing attempt.
          // The worker's Stripe dispatch behavior has its own payment-domain coverage.
          return [];
        }
        throw new Error(`Unexpected paid cancellation SQL: ${statement}`);
      }),
    transactionControl: (command) =>
      Effect.sync(() => {
        transactionCommands.push(command);
        transactionOpen = command === 'BEGIN';
        if (command === 'BEGIN') transactionNumber++;
      }),
  });
  return {
    databaseLayer,
    refundAllocations,
    refundClaims,
    transactionCommands,
    writes,
  };
};

describe('event registration cancellation handlers', () => {
  it.effect(
    'keeps cancellation URL failures out of the public error and logs the failed operation',
    () =>
      Effect.gen(function* () {
        const logs: Record<string, unknown>[] = [];
        const logger = Logger.make(({ fiber }) => {
          logs.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
        });
        const { databaseLayer, insertedEmails, transactionCommands, writes } =
          createFreeCancellationDatabase({
            registration: createCancellationRegistration({
              event: {
                start: new Date('2026-09-19T09:00:00.000Z'),
                title: 'City tour',
              },
            }),
          });
        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              nowIso: '2026-09-18T09:00:00.000Z',
              tenant: { ...tenant, domain: '' },
            }),
          ),
          Effect.provide(Logger.layer([logger])),
        );

        expect(error).toBeInstanceOf(EventRegistrationInternalError);
        expect(error.message).toBe(
          'The event link could not be prepared. Contact an organizer.',
        );
        expect(error).not.toHaveProperty('cause');
        expect(
          Schema.encodeUnknownSync(
            Schema.toCodecJson(EventRegistrationInternalError),
          )(error),
        ).toEqual({
          _tag: 'EventRegistrationInternalError',
          message:
            'The event link could not be prepared. Contact an organizer.',
        });
        expect(logs).toContainEqual(
          expect.objectContaining({
            operation: 'eventRegistration.notification.eventUrl',
          }),
        );
        expect(writes).toEqual([]);
        expect(insertedEmails).toEqual([]);
        expect(transactionCommands).toEqual([]);
      }),
  );

  it('resolves registration option cancellation policy over tenant defaults', () => {
    expect(resolveCancellationDeadlineHoursBeforeStart(null, 120)).toBe(120);
    expect(resolveCancellationDeadlineHoursBeforeStart(0, 120)).toBe(0);
    expect(resolveRefundFeesOnCancellation(null, true)).toBe(true);
    expect(resolveRefundFeesOnCancellation(false, true)).toBe(false);
  });

  it('derives owner cancellation availability from the effective deadline', () => {
    const eventStart = new Date('2026-09-19T09:00:00.000Z');
    const beforeDeadline = new Date('2026-09-18T08:59:59.999Z');
    const atDeadline = new Date('2026-09-18T09:00:00.000Z');

    expect(
      registrationCancellationAvailability({
        checkInTime: null,
        deadlineHoursBeforeStart: resolveCancellationDeadlineHoursBeforeStart(
          null,
          24,
        ),
        eventStart,
        now: beforeDeadline,
        pendingPayment: false,
      }),
    ).toEqual({
      cancellationAvailable: true,
      cancellationBlockedReason: 'none',
    });
    expect(
      registrationCancellationAvailability({
        checkInTime: null,
        deadlineHoursBeforeStart: resolveCancellationDeadlineHoursBeforeStart(
          null,
          24,
        ),
        eventStart,
        now: atDeadline,
        pendingPayment: false,
      }),
    ).toEqual({
      cancellationAvailable: false,
      cancellationBlockedReason: 'deadlinePassed',
    });
    expect(
      registrationCancellationAvailability({
        checkInTime: null,
        deadlineHoursBeforeStart: resolveCancellationDeadlineHoursBeforeStart(
          0,
          24,
        ),
        eventStart,
        now: atDeadline,
        pendingPayment: false,
      }),
    ).toEqual({
      cancellationAvailable: true,
      cancellationBlockedReason: 'none',
    });
  });

  it('allows an unpaid pending checkout to be abandoned after the deadline or event start', () => {
    for (const now of [
      new Date('2026-09-18T12:00:00Z'),
      new Date('2026-09-20T12:00:00Z'),
    ]) {
      expect(
        registrationCancellationAvailability({
          checkInTime: null,
          deadlineHoursBeforeStart: 48,
          eventStart: new Date('2026-09-19T09:00:00Z'),
          now,
          pendingPayment: true,
        }),
      ).toEqual({
        cancellationAvailable: true,
        cancellationBlockedReason: 'none',
      });
    }
  });

  it('reports check-in and event start before the deadline fallback', () => {
    const eventStart = new Date('2026-09-19T09:00:00.000Z');

    expect(
      registrationCancellationAvailability({
        checkInTime: new Date('2026-09-18T08:00:00.000Z'),
        deadlineHoursBeforeStart: 48,
        eventStart,
        now: new Date('2026-09-18T09:00:00.000Z'),
        pendingPayment: false,
      }),
    ).toEqual({
      cancellationAvailable: false,
      cancellationBlockedReason: 'checkedIn',
    });
    expect(
      registrationCancellationAvailability({
        checkInTime: null,
        deadlineHoursBeforeStart: 0,
        eventStart,
        now: eventStart,
        pendingPayment: false,
      }),
    ).toEqual({
      cancellationAvailable: false,
      cancellationBlockedReason: 'eventStarted',
    });
  });

  it('enforces the cancellation boundary and derives exact Stripe refund terms', () => {
    const eventStart = new Date('2026-07-10T14:00:00.000Z');
    expect(
      hasReachedRegistrationCancellationDeadline({
        deadlineHoursBeforeStart: 2,
        eventStart,
        now: new Date('2026-07-10T11:59:59.999Z'),
      }),
    ).toBe(false);
    expect(
      hasReachedRegistrationCancellationDeadline({
        deadlineHoursBeforeStart: 2,
        eventStart,
        now: new Date('2026-07-10T12:00:00.000Z'),
      }),
    ).toBe(true);
    expect(
      registrationCancellationStripeRefundTerms({
        grossAmount: 2500,
        refundFeesOnCancellation: true,
        stripeNetAmount: 2175,
      }),
    ).toEqual({ amount: 2500, applicationFeeRefunded: true });
    expect(
      registrationCancellationStripeRefundTerms({
        grossAmount: 2500,
        refundFeesOnCancellation: false,
        stripeNetAmount: 2175,
      }),
    ).toEqual({ amount: 2175, applicationFeeRefunded: false });
    expect(
      registrationCancellationStripeRefundTerms({
        grossAmount: 2500,
        refundFeesOnCancellation: false,
        stripeNetAmount: null,
      }),
    ).toBeUndefined();
    expect(
      registrationCancellationStripeRefundTerms({
        grossAmount: 1000,
        refundFeesOnCancellation: false,
        stripeNetAmount: 0,
      }),
    ).toEqual({ amount: 0, applicationFeeRefunded: false });
    for (const stripeNetAmount of [-1, NaN, 0.5]) {
      expect(
        registrationCancellationStripeRefundTerms({
          grossAmount: 1000,
          refundFeesOnCancellation: false,
          stripeNetAmount,
        }),
      ).toBeUndefined();
    }
  });

  it.effect(
    'rejects an already-stale confirmation before reconciliation or cancellation side effects',
    () =>
      Effect.gen(function* () {
        const retrieveCharge = vi.fn();
        const retrievePaymentIntent = vi.fn();
        const stripe = createStripeClientDouble();
        vi.spyOn(stripe.charges, 'retrieve').mockImplementation(retrieveCharge);
        vi.spyOn(stripe.paymentIntents, 'retrieve').mockImplementation(
          retrievePaymentIntent,
        );
        const { databaseLayer, queries, transactionCommands } =
          createCancellationReadDatabase({
            registration: createCancellationRegistration({
              addonPurchases: [
                { addonId: 'addon-1', purchasedQuantity: 1, quantity: 1 },
              ],
              transactions: [
                createCancellationTransaction({
                  amount: 2500,
                  status: 'successful',
                  stripePaymentIntentId: 'pi_123',
                }),
              ],
            }),
          });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: true,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer, stripe })),
        );

        expect(error).toBeInstanceOf(EventRegistrationConflictError);
        expect(error.message).toContain(
          'Nothing was cancelled, no refund was started, and no places or add-ons were released',
        );
        expect(queries).toHaveLength(1);
        expect(transactionCommands).toEqual([]);
        expect(retrieveCharge).not.toHaveBeenCalled();
        expect(retrievePaymentIntent).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    'rejects a registration status change after confirmation before any cancellation write',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration();
        const { databaseLayer, queries, transactionCommands } =
          createCancellationLockConflictDatabase({
            lockedRegistration: { ...registration, status: 'PENDING' },
            registration,
          });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error).toBeInstanceOf(EventRegistrationConflictError);
        expect(error.message).toContain(
          'Nothing was cancelled, no refund was started, and no places or add-ons were released',
        );
        expect(
          queries.every(({ statement }) => statement.startsWith('select ')),
        ).toBe(true);
        expect(transactionCommands).toEqual(['BEGIN', 'ROLLBACK']);
      }),
  );

  it.effect(
    'rejects a registration payment-state change after confirmation before any cancellation write',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration({
          status: 'PENDING',
        });
        const { databaseLayer, queries, transactionCommands } =
          createCancellationLockConflictDatabase({
            lockedRegistration: registration,
            lockedTransactions: [createCancellationTransaction()],
            registration,
          });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error).toBeInstanceOf(EventRegistrationConflictError);
        expect(error.message).toContain(
          'Nothing was cancelled, no refund was started, and no places or add-ons were released',
        );
        expect(
          queries.every(({ statement }) => statement.startsWith('select ')),
        ).toBe(true);
        expect(transactionCommands).toEqual(['BEGIN', 'ROLLBACK']);
      }),
  );

  it.effect(
    'blocks participant cancellation at the configured tenant deadline without mutating state',
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-07-01T09:00:00.000Z'));
        const { databaseLayer, transactionCommands } =
          createCancellationReadDatabase({
            registration: createCancellationRegistration({
              event: {
                start: new Date('2026-09-19T09:00:00.000Z'),
                title: 'City tour',
              },
            }),
          });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.ensuring(Effect.sync(() => vi.useRealTimers())),
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              nowIso: '2026-09-18T09:00:00.000Z',
              tenant: {
                ...tenant,
                cancellationDeadlineHoursBeforeStart: 24,
              },
              user: createUser({
                permissions: ['events:cancelRegistrations'],
              }),
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe(
          'The attendee cancellation deadline has passed, so this sign-up was not cancelled, no refund was started, and no places were released.',
        );
        expect(transactionCommands).toEqual([]);
      }),
  );

  it.effect(
    'allows event organizers to cancel after the participant deadline',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createFreeCancellationDatabase({
            cancellationDeadlineHoursBeforeStart: 120,
            organizer: true,
            registration: createCancellationRegistration({
              userId: 'attendee-1',
            }),
            scope: {
              eventId: 'event-1',
              kind: 'organizer',
              userId: 'attendee-1',
            },
          });

        yield* eventRegistrationHandlers['events.cancelEventRegistration'](
          {
            eventId: 'event-1',
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            expectedUserId: 'attendee-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelEventRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              tenant: {
                ...tenant,
                cancellationDeadlineHoursBeforeStart: 120,
              },
              user: createUser({
                permissions: ['events:cancelRegistrations'],
              }),
            }),
          ),
        );

        expect(
          writes.filter(({ statement }) => statement.startsWith('update ')),
        ).toHaveLength(2);
        expect(writes[1]?.statement).toContain(
          `"${eventRegistrationOptions.confirmedSpots.name}" - $1`,
        );
        expect(writes[1]?.parameters).toEqual([
          1,
          expect.any(String),
          'option-1',
          1,
        ]);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'rejects event registration cancellation without organizer access',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, queries, transactionCommands } =
          createCancellationReadDatabase();

        const error = yield* eventRegistrationHandlers[
          'events.cancelEventRegistration'
        ](
          {
            eventId: 'event-1',
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            expectedUserId: 'attendee-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelEventRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error['_tag']).toBe('RpcForbiddenError');
        expect(queries).toHaveLength(1);
        expect(transactionCommands).toEqual([]);
      }),
  );

  it.effect(
    'requires the separate cancellation capability for organizer add-on cancellation',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, queries, transactionCommands } =
          createCancellationReadDatabase();

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistrationAddon'
        ](
          {
            operationKey: 'cancel-addon-1',
            quantity: 1,
            reason: 'Damaged item',
            refundRequested: false,
            registrationAddonId: 'registration-addon-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistrationAddon'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(error['_tag']).toBe('RpcForbiddenError');
        if (error._tag !== 'RpcForbiddenError')
          throw new Error('Expected a forbidden registration mutation');
        expect(error.permission).toBe('events:cancelRegistrations');
        expect(queries).toHaveLength(1);
        expect(transactionCommands).toEqual([]);
      }),
  );

  it.effect(
    'uses a registration option override to allow participant cancellation',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration();
        const { databaseLayer, transactionCommands, writes } =
          createFreeCancellationDatabase({
            cancellationDeadlineHoursBeforeStart: 120,
            registration: {
              ...registration,
              registrationOption: {
                ...registration.registrationOption,
                cancellationDeadlineHoursBeforeStart: 0,
              },
            },
          });

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              tenant: {
                ...tenant,
                cancellationDeadlineHoursBeforeStart: 120,
              },
            }),
          ),
        );

        expect(
          writes.filter(({ statement }) => statement.startsWith('update ')),
        ).toHaveLength(2);
        expect(writes[1]?.statement).toContain(
          `"${eventRegistrationOptions.confirmedSpots.name}" - $1`,
        );
        expect(writes[1]?.parameters).toEqual([
          1,
          expect.any(String),
          'option-1',
          1,
        ]);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'cancels confirmed guest registrations and releases buyer plus guest spots',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createFreeCancellationDatabase({
            registration: createCancellationRegistration({ guestCount: 2 }),
          });

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(writes[1]?.statement).toContain(
          `"${eventRegistrationOptions.confirmedSpots.name}" - $1`,
        );
        expect(writes[1]?.parameters).toEqual([
          3,
          expect.any(String),
          'option-1',
          3,
        ]);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'queues participant cancellation and informational waitlist emails in the cancellation transaction',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration({ guestCount: 2 });
        const { databaseLayer, insertedEmails, transactionCommands } =
          createFreeCancellationDatabase({
            registration: {
              ...registration,
              registrationOption: {
                ...registration.registrationOption,
                eventRegistrations: [
                  {
                    id: 'waitlist-registration-1',
                    status: 'WAITLIST',
                    user: {
                      communicationEmail: 'waitlist.contact@example.com',
                      email: 'waitlist@example.com',
                    },
                  },
                ],
              },
            },
          });

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
        expect(insertedEmails).toEqual([
          expect.objectContaining({
            idempotencyKey: 'registration-cancelled/tenant-1/registration-1',
            kind: 'registrationCancelled',
            toEmail: 'attendee.contact@example.com',
          }),
          expect.objectContaining({
            idempotencyKey:
              'waitlist-spot-available/tenant-1/waitlist-registration-1/cancellation-registration-1',
            kind: 'waitlistSpotAvailable',
            toEmail: 'waitlist.contact@example.com',
          }),
        ]);
        expect(insertedEmails[0]?.['html']).toContain(
          'https://tenant.example.com/events/event-1',
        );
        expect(insertedEmails[0]?.['text']).toContain(
          'No refund was started for this cancellation.',
        );
        expect(insertedEmails[1]?.['text']).toContain(
          'We have not held a place for you',
        );
      }),
  );

  it.effect(
    'aborts cancellation when the required registration user relation is missing',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, insertedEmails, transactionCommands, writes } =
          createFreeCancellationDatabase({
            registration: createCancellationRegistration({
              guestCount: 2,
              user: null,
            }),
            scope: { kind: 'tenant' },
          });

        const error = yield* cancelRegistrationForTenant({
          cancelledBy: 'organizer',
          enforceParticipantDeadline: false,
          executiveUserId: 'organizer-1',
          registrationId: 'registration-1',
          targetTenant: tenant,
        }).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error).toBeInstanceOf(EventRegistrationInternalError);
        expect(error.message).toBe(
          'The ticket owner could not be verified. Nothing was cancelled, no refund was started, and no places or add-ons were released. Reopen the ticket and try again.',
        );
        expect(transactionCommands).toEqual([]);
        expect(insertedEmails).toEqual([]);
        expect(writes).toEqual([]);
      }),
  );

  it.effect(
    'aborts cancellation when a notified waitlist user relation is missing',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration({ guestCount: 2 });
        const { databaseLayer, insertedEmails, transactionCommands, writes } =
          createFreeCancellationDatabase({
            registration: {
              ...registration,
              registrationOption: {
                ...registration.registrationOption,
                eventRegistrations: [
                  {
                    id: 'waitlist-registration-1',
                    status: 'WAITLIST',
                    user: null,
                  },
                ],
              },
            },
            scope: { kind: 'tenant' },
          });

        const error = yield* cancelRegistrationForTenant({
          cancelledBy: 'organizer',
          enforceParticipantDeadline: false,
          executiveUserId: 'organizer-1',
          registrationId: 'registration-1',
          targetTenant: tenant,
        }).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error).toBeInstanceOf(EventRegistrationInternalError);
        expect(error.message).toBe(
          'A person on the waitlist could not be verified. Nothing was cancelled, no refund was started, and no places or add-ons were released. Reopen the ticket and try again.',
        );
        expect(transactionCommands).toEqual([]);
        expect(insertedEmails).toEqual([]);
        expect(writes).toEqual([]);
      }),
  );

  it.effect(
    'passes the platform administrator actor to the cancellation email',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, insertedEmails, transactionCommands } =
          createFreeCancellationDatabase({
            registration: createCancellationRegistration({
              guestCount: 2,
              userId: 'attendee-1',
            }),
            scope: { kind: 'tenant' },
          });

        yield* cancelRegistrationForTenant({
          cancelledBy: 'platformAdministrator',
          enforceParticipantDeadline: false,
          executiveUserId: null,
          registrationId: 'registration-1',
          targetTenant: tenant,
        }).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
        expect(insertedEmails).toHaveLength(1);
        expect(insertedEmails[0]?.['text']).toContain(
          'Evorto cancelled your ticket',
        );
      }),
  );

  it.effect(
    'fails closed when a persisted non-Stripe payment reaches cancellation',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createPaidCancellationDatabase({ mode: 'invalidCash' });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error).toBeInstanceOf(EventRegistrationConflictError);
        expect(error.message).toContain(
          'Stripe payment ownership or acquisition settlement is inconsistent',
        );
        expect(writes).toEqual([]);
        expect(transactionCommands).toEqual(['BEGIN', 'ROLLBACK']);
      }),
  );

  it.effect(
    'creates an exact Stripe refund claim when a free registration has only a paid add-on source',
    () =>
      Effect.gen(function* () {
        const {
          databaseLayer,
          refundAllocations,
          refundClaims,
          transactionCommands,
        } = createPaidCancellationDatabase({ mode: 'addon' });

        const outcome = yield* cancelRegistrationForTenant({
          cancelledBy: 'organizer',
          enforceParticipantDeadline: false,
          executiveUserId: 'organizer-1',
          registrationId: 'registration-1',
          targetTenant: tenant,
        }).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(outcome).toEqual(
          expect.objectContaining({
            refundClaimId: expect.any(String),
            refundTransactionId: expect.any(String),
            status: 'cancelled',
          }),
        );
        expect(refundClaims).toHaveLength(1);
        expect(refundClaims[0]?.parameters).toEqual([
          expect.any(String),
          tenant.id,
          -750,
          'Ticket refund',
          'EUR',
          'event-1',
          'registration-1',
          'organizer-1',
          false,
          'stripe',
          'registration-cancellation:registration-1:addon-transaction-1',
          'addon-transaction-1',
          'pending',
          'acct_persisted',
          true,
          expect.any(String),
          'attendee-1',
          'refund',
        ]);
        expect(refundAllocations).toHaveLength(1);
        expect(refundAllocations[0]?.parameters).toEqual([
          'acquisition-registration-1',
          'acquisition-payment-1',
          75,
          true,
          'acquisition-component-addon-1',
          'event-1',
          expect.any(String),
          750,
          expect.any(String),
          637,
          'registration-cancellation:registration-1:acquisition-component-addon-1',
          'addon_cancellation',
          'purchase-1',
          3,
          750,
          refundClaims[0]?.parameters[0],
          'registration-1',
          38,
          tenant.id,
        ]);
        expect(transactionCommands).toEqual([
          'BEGIN',
          'COMMIT',
          'BEGIN',
          'COMMIT',
        ]);
      }),
  );

  it.effect(
    'cancels a paid add-on without a refund claim when its refundable net is zero',
    () =>
      Effect.gen(function* () {
        const {
          databaseLayer,
          refundAllocations,
          refundClaims,
          transactionCommands,
          writes,
        } = createPaidCancellationDatabase({
          mode: 'addon',
          refundFeesOnCancellation: false,
          settlement: { appFee: 950, stripeFee: 50, stripeNetAmount: 0 },
        });

        const outcome = yield* cancelRegistrationForTenant({
          cancelledBy: 'organizer',
          enforceParticipantDeadline: false,
          executiveUserId: 'organizer-1',
          registrationId: 'registration-1',
          targetTenant: tenant,
        }).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(outcome).toEqual({
          refundClaimId: null,
          refundTransactionId: null,
          status: 'cancelled',
        });
        expect(refundClaims).toEqual([]);
        expect(refundAllocations).toEqual([]);
        expect(writes).toContainEqual({
          parameters: ['no_monetary_refund_required', expect.any(String)],
          statement: expect.stringContaining(
            `update "${getTableName(eventRegistrationAddonFulfillmentEvents)}"`,
          ),
        });
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'persists a durable Stripe refund claim against its historical Stripe account',
    () =>
      Effect.gen(function* () {
        const {
          databaseLayer,
          refundAllocations,
          refundClaims,
          transactionCommands,
          writes,
        } = createPaidCancellationDatabase();
        const stripe = createStripeClientDouble();

        yield* cancelRegistrationForTenant({
          cancelledBy: 'organizer',
          enforceParticipantDeadline: false,
          executiveUserId: null,
          registrationId: 'registration-1',
          targetTenant: {
            ...tenant,
            stripeAccountId: 'acct_123',
          },
        }).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              stripe,
              tenant: {
                ...tenant,
                stripeAccountId: 'acct_123',
              },
            }),
          ),
        );

        const counterUpdate = writes.find(({ statement }) =>
          statement.startsWith(
            `update "${getTableName(eventRegistrationOptions)}"`,
          ),
        );
        expect(counterUpdate?.statement).toContain(
          `"${eventRegistrationOptions.confirmedSpots.name}" - $1`,
        );
        expect(counterUpdate?.parameters).toEqual([
          2,
          expect.any(String),
          'option-1',
          2,
        ]);
        expect(stripe.refunds.create).not.toHaveBeenCalled();
        expect(refundClaims).toHaveLength(1);
        expect(refundClaims[0]?.parameters).toEqual([
          expect.any(String),
          tenant.id,
          -2500,
          'Ticket refund',
          'EUR',
          'event-1',
          'registration-1',
          null,
          false,
          'stripe',
          'registration-cancellation:registration-1:transaction-1',
          'transaction-1',
          'pending',
          'acct_persisted',
          true,
          expect.any(String),
          'attendee-1',
          'refund',
        ]);
        const nextAttemptAt = refundClaims[0]?.parameters[15];
        if (typeof nextAttemptAt !== 'string')
          throw new Error('Refund retry timestamp missing');
        expect(Number.isFinite(Date.parse(nextAttemptAt))).toBe(true);
        expect(refundClaims[0]?.parameters[13]).not.toBe('acct_123');
        expect(refundAllocations).toHaveLength(1);
        expect(refundAllocations[0]?.parameters).toEqual([
          'acquisition-registration-1',
          'acquisition-payment-1',
          250,
          true,
          'acquisition-component-registration',
          'event-1',
          null,
          2500,
          expect.any(String),
          2175,
          'registration-cancellation:registration-1:acquisition-component-registration',
          'registration_cancellation',
          null,
          2,
          2500,
          refundClaims[0]?.parameters[0],
          'registration-1',
          75,
          tenant.id,
        ]);
        expect(transactionCommands).toEqual([
          'BEGIN',
          'COMMIT',
          'BEGIN',
          'COMMIT',
        ]);
      }),
  );

  it.effect(
    'keeps an unbound pending payment claim and its reserved spot intact',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, queries, transactionCommands } =
          createCancellationReadDatabase({
            registration: createCancellationRegistration({
              status: 'PENDING',
              transactions: [
                createCancellationTransaction({
                  stripeCheckoutSessionId: null,
                }),
              ],
            }),
          });

        const stripe = createStripeClientDouble();
        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: true,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer, stripe })),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe(
          'Payment setup needs review, so this request did not cancel the registration or release its reserved place. Keep this sign-up and contact the event organizer or Evorto support before starting another payment.',
        );
        expect(transactionCommands).toEqual([]);
        expect(
          queries.every(({ statement }) => statement.startsWith('select ')),
        ).toBe(true);
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
        expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
        expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
        expect(stripe.refunds.create).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    'refuses generic recipient cancellation before expiring an active transfer checkout',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands } =
          createCancellationReadDatabase({
            activeTransferId: 'transfer-1',
            registration: createCancellationRegistration({
              guestCount: 3,
              id: 'recipient-registration-1',
              status: 'PENDING',
              transactions: [
                createCancellationTransaction({
                  id: 'recipient-transaction-1',
                  stripeCheckoutSessionId: 'checkout-transfer-1',
                }),
              ],
            }),
          });
        const stripe = createStripeClientDouble();

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: true,
            expectedStatus: 'PENDING',
            registrationId: 'recipient-registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer, stripe })),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toContain('active transfer');
        expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
        expect(transactionCommands).toEqual([]);
      }),
  );

  it.effect(
    'rolls back cancellation when a transfer becomes active under the registration lock',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration();
        const { databaseLayer, queries, transactionCommands } =
          createCancellationLockConflictDatabase({
            activeTransfer: {
              expiresAt: registration.event.start,
              id: 'transfer-race',
              status: 'open',
            },
            lockedRegistration: registration,
            registration,
          });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(createSqlContextLayer({ databaseLayer })),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toContain('active transfer');
        expect(
          queries.every(({ statement }) => statement.startsWith('select ')),
        ).toBe(true);
        expect(transactionCommands).toEqual(['BEGIN', 'ROLLBACK']);
      }),
  );

  it.effect(
    'does not release a checkout claim that becomes bound after preflight',
    () =>
      Effect.gen(function* () {
        const registration = createCancellationRegistration({
          status: 'PENDING',
        });
        const { databaseLayer, queries, transactionCommands } =
          createCancellationLockConflictDatabase({
            lockedRegistration: registration,
            lockedTransactions: [
              createCancellationTransaction({
                id: 'transaction-race',
                stripeCheckoutSessionId: 'checkout-race',
              }),
            ],
            registration,
          });
        const stripe = createStripeClientDouble();

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: false,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              stripe,
              tenant: {
                ...tenant,
                stripeAccountId: 'acct_123',
              },
            }),
          ),
          Effect.flip,
        );
        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe(
          'The sign-up or payment changed after you confirmed. Nothing was cancelled, no refund was started, and no places or add-ons were released. Review the current sign-up, then confirm again.',
        );
        expect(
          queries.every(({ statement }) => statement.startsWith('select ')),
        ).toBe(true);
        expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
        expect(transactionCommands).toEqual(['BEGIN', 'ROLLBACK']);
      }),
  );

  it.effect(
    'keeps a bound checkout claim and reservation when Stripe expiry fails',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createPendingCancellationDatabase();
        const stripe = createStripeClientDouble();
        vi.mocked(stripe.checkout.sessions.expire).mockRejectedValueOnce(
          new Error('Stripe unavailable'),
        );
        vi.mocked(stripe.checkout.sessions.retrieve).mockRejectedValueOnce(
          new Error('Stripe unavailable'),
        );

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: true,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              stripe,
              tenant: {
                ...tenant,
                stripeAccountId: 'acct_123',
              },
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationInternalError');
        expect(error.message).toBe(
          'The pending sign-up could not be cancelled. Nothing was changed and no places were released. Reopen it and review the current payment before selecting Cancel sign-up again.',
        );
        expect(error).not.toHaveProperty('cause');
        expect(stripe.checkout.sessions.expire).toHaveBeenCalledOnce();
        expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledOnce();
        expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith(
          'checkout-1',
          undefined,
          { stripeAccount: 'acct_123' },
        );
        expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith(
          'checkout-1',
          undefined,
          { stripeAccount: 'acct_123' },
        );
        expect(writes).toHaveLength(1);
        expect(writes[0]?.statement).toContain(
          `"${transactions.stripeCheckoutCancellationRequestedAt.name}" =`,
        );
        expect(writes[0]?.statement).toContain('update "transactions"');
        expect(writes[0]?.transaction).toBe(1);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'treats a concurrently expired and locally cancelled checkout as success',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createPendingCancellationDatabase({
            cancelledBeforeFinalizationLock: true,
          });
        const stripe = createStripeClientDouble();
        vi.mocked(stripe.checkout.sessions.expire).mockRejectedValueOnce(
          new Error('Checkout is already expired'),
        );
        vi.mocked(stripe.checkout.sessions.retrieve).mockResolvedValueOnce(
          checkoutSessionResponse({ id: 'checkout-1', status: 'expired' }),
        );

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: true,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              stripe,
              tenant: {
                ...tenant,
                stripeAccountId: 'acct_123',
              },
            }),
          ),
        );

        expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith(
          'checkout-1',
          undefined,
          { stripeAccount: 'acct_123' },
        );
        expect(transactionCommands).toEqual([
          'BEGIN',
          'COMMIT',
          'BEGIN',
          'COMMIT',
        ]);
        expect(writes).toHaveLength(1);
        expect(writes[0]?.transaction).toBe(1);
        expect(writes[0]?.statement).toContain(
          `"${transactions.stripeCheckoutCancellationRequestedAt.name}" =`,
        );
      }),
  );

  it.effect(
    'does not release reservations when payment completion wins cancellation finalization',
    () =>
      Effect.gen(function* () {
        const {
          databaseLayer,
          pendingTransaction,
          transactionCommands,
          writes,
        } = createPendingCancellationDatabase({
          pendingTransaction: createCancellationTransaction({
            id: 'transaction-race',
            stripeCheckoutSessionId: 'checkout-race',
          }),
        });
        const stripe = createStripeClientDouble({
          expireCheckoutSession: vi.fn(async () => {
            pendingTransaction.status = 'successful';
            return checkoutSessionResponse({
              id: 'checkout-race',
              status: 'expired',
            });
          }),
        });

        const error = yield* eventRegistrationHandlers[
          'events.cancelRegistration'
        ](
          {
            expectedPaymentPending: true,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              stripe,
              tenant: {
                ...tenant,
                stripeAccountId: 'acct_123',
              },
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toContain(
          'Nothing was cancelled, no refund was started, and no places or add-ons were released',
        );
        expect(writes).toHaveLength(1);
        expect(writes[0]?.statement).toContain(
          `"${transactions.stripeCheckoutCancellationRequestedAt.name}" =`,
        );
        expect(writes[0]?.transaction).toBe(1);
        expect(
          pendingTransaction.stripeCheckoutCancellationRequestedAt,
        ).toBeInstanceOf(Date);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'cancels unapproved manual applications without releasing reserved spots',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createFreeCancellationDatabase({
            registration: createCancellationRegistration({ status: 'PENDING' }),
          });

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: false,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(
          writes.filter(({ statement }) => statement.startsWith('update ')),
        ).toEqual([
          expect.objectContaining({
            parameters: [
              expect.any(String),
              'CANCELLED',
              'registration-1',
              tenant.id,
              'PENDING',
              'scanner-1',
            ],
            statement: expect.stringContaining('update "event_registrations"'),
          }),
        ]);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );

  it.effect(
    'cancels unpaid checkout after the ticket deadline and releases buyer plus guest reserved spots',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, lifecycle, transactionCommands, writes } =
          createPendingCancellationDatabase({ guestCount: 2 });
        const stripe = createStripeClientDouble({
          expireCheckoutSession: vi.fn(async () => {
            lifecycle.push('stripe-expire');
            return checkoutSessionResponse({
              id: 'checkout-1',
              status: 'expired',
            });
          }),
        });

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: true,
            expectedStatus: 'PENDING',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              nowIso: new Date().toISOString(),
              stripe,
              tenant: {
                ...tenant,
                cancellationDeadlineHoursBeforeStart: 48,
                stripeAccountId: 'acct_123',
              },
            }),
          ),
        );

        const counterUpdate = writes.find(({ statement }) =>
          statement.startsWith('update "event_registration_options"'),
        );
        expect(counterUpdate?.statement).toContain(
          `"${eventRegistrationOptions.reservedSpots.name}" - $1`,
        );
        expect(counterUpdate?.parameters).toEqual([
          3,
          expect.any(String),
          'option-1',
          3,
        ]);
        expect(counterUpdate?.transaction).toBe(2);
        expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith(
          'checkout-1',
          undefined,
          { stripeAccount: 'acct_123' },
        );
        expect(transactionCommands).toEqual([
          'BEGIN',
          'COMMIT',
          'BEGIN',
          'COMMIT',
        ]);
        expect(lifecycle).toEqual([
          'BEGIN',
          'mark-cancellation',
          'COMMIT',
          'stripe-expire',
          'BEGIN',
          'cancel-registration',
          'release-reservation',
          'queue-cancellation-email',
          'cancel-payment',
          'COMMIT',
        ]);
      }),
  );

  it.effect('rejects checked-in registration cancellation', () =>
    Effect.gen(function* () {
      const { databaseLayer, transactionCommands } =
        createCancellationReadDatabase({
          registration: createCancellationRegistration({
            checkInTime: new Date(),
          }),
        });

      const error = yield* eventRegistrationHandlers[
        'events.cancelRegistration'
      ](
        {
          expectedPaymentPending: false,
          expectedStatus: 'CONFIRMED',
          registrationId: 'registration-1',
        },
        handlerOptions('events.cancelRegistration'),
      ).pipe(
        Effect.flip,
        Effect.provide(createSqlContextLayer({ databaseLayer })),
      );

      expect(error['_tag']).toBe('EventRegistrationConflictError');
      expect(error.message).toBe(
        'Checked-in registrations cannot be cancelled',
      );
      expect(transactionCommands).toEqual([]);
    }),
  );

  it.effect(
    'cancels waitlisted registrations and releases a waitlist spot',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, transactionCommands, writes } =
          createFreeCancellationDatabase({
            registration: createCancellationRegistration({
              status: 'WAITLIST',
            }),
          });

        yield* eventRegistrationHandlers['events.cancelRegistration'](
          {
            expectedPaymentPending: false,
            expectedStatus: 'WAITLIST',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelRegistration'),
        ).pipe(Effect.provide(createSqlContextLayer({ databaseLayer })));

        expect(
          writes.filter(({ statement }) => statement.startsWith('update ')),
        ).toHaveLength(2);
        expect(writes[1]?.statement).toContain(
          `"${eventRegistrationOptions.waitlistSpots.name}" - $2`,
        );
        expect(writes[1]?.parameters).toEqual([
          expect.any(String),
          1,
          'option-1',
          1,
        ]);
        expect(transactionCommands).toEqual(['BEGIN', 'COMMIT']);
      }),
  );
});

describe('event registration scan handlers', () => {
  it.effect('gives scanner-specific recovery for a missing ticket', () =>
    Effect.gen(function* () {
      const databaseLayer = createScanReadDatabaseLayer({ registration: null });
      const error = yield* eventRegistrationHandlers[
        'events.registrationScanned'
      ](
        { checkInMethod: 'scan', registrationId: 'registration-1' },
        handlerOptions('events.registrationScanned'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );
      expect(error['_tag']).toBe('EventRegistrationNotFoundError');
      expect(error.message).toBe(
        'Ticket not found. Check the QR code or ask an organizer for help.',
      );
    }),
  );

  it.effect('rejects scan reads for users who cannot check in this event', () =>
    Effect.gen(function* () {
      const databaseLayer = createScanReadDatabaseLayer({
        registration: scannedRegistration,
      });

      const error = yield* eventRegistrationHandlers[
        'events.registrationScanned'
      ](
        { checkInMethod: 'scan', registrationId: 'registration-1' },
        handlerOptions('events.registrationScanned'),
      ).pipe(
        Effect.flip,
        Effect.provide(createSqlContextLayer({ databaseLayer })),
      );

      expect(error['_tag']).toBe('RpcForbiddenError');
    }),
  );

  it.effect('disables scan check-in before the pre-start window opens', () =>
    Effect.gen(function* () {
      const databaseLayer = createScanReadDatabaseLayer({
        registration: {
          ...scannedRegistration,
          event: {
            ...scannedRegistration.event,
            start: new Date(Date.now() + 2 * 60 * 60 * 1000),
          },
        },
      });

      const result = yield* eventRegistrationHandlers[
        'events.registrationScanned'
      ](
        { checkInMethod: 'scan', registrationId: 'registration-1' },
        handlerOptions('events.registrationScanned'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(result.allowCheckin).toBe(false);
      expect(result.checkInTimingIssue).toBe('notOpen');
      expect(result.registrationStatus).toBe('CONFIRMED');
      expect(result.registrationStatusIssue).toBe(false);
      expect(result.sameUserIssue).toBe(false);
    }),
  );

  it.effect('reports a scan after the post-event grace period as ended', () =>
    Effect.gen(function* () {
      const databaseLayer = createScanReadDatabaseLayer({
        registration: {
          ...scannedRegistration,
          event: {
            ...scannedRegistration.event,
            end: new Date(Date.now() - 3 * 60 * 60 * 1000),
            start: new Date(Date.now() - 5 * 60 * 60 * 1000),
          },
        },
      });

      const result = yield* eventRegistrationHandlers[
        'events.registrationScanned'
      ](
        { checkInMethod: 'scan', registrationId: 'registration-1' },
        handlerOptions('events.registrationScanned'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(result.allowCheckin).toBe(false);
      expect(result.checkInTimingIssue).toBe('ended');
    }),
  );

  it.effect(
    'evaluates the scan window against the configured server clock',
    () =>
      Effect.gen(function* () {
        const nowIso = '2026-09-15T12:00:00.000Z';
        const databaseLayer = createScanReadDatabaseLayer({
          registration: {
            ...scannedRegistration,
            event: {
              ...scannedRegistration.event,
              end: new Date('2026-09-15T14:00:00.000Z'),
              start: new Date('2026-09-15T12:30:00.000Z'),
            },
          },
        });

        const result = yield* eventRegistrationHandlers[
          'events.registrationScanned'
        ](
          { checkInMethod: 'scan', registrationId: 'registration-1' },
          handlerOptions('events.registrationScanned'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              nowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(result.allowCheckin).toBe(true);
        expect(result.checkInTimingIssue).toBeNull();
      }),
  );

  it.effect(
    'keeps clock configuration diagnostics in server logs instead of the scan error',
    () =>
      Effect.gen(function* () {
        const logs: Record<string, unknown>[] = [];
        const logger = Logger.make(({ fiber }) => {
          logs.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
        });
        const sourceError = new ConfigProvider.SourceError({
          message: 'clock provider source unavailable',
        });
        const provider = ConfigProvider.make(() => Effect.fail(sourceError));
        const databaseLayer = createScanReadDatabaseLayer({
          registration: scannedRegistration,
        });
        const error = yield* eventRegistrationHandlers[
          'events.registrationScanned'
        ](
          { checkInMethod: 'scan', registrationId: 'registration-1' },
          handlerOptions('events.registrationScanned'),
        ).pipe(
          Effect.flip,
          Effect.provideService(ConfigProvider.ConfigProvider, provider),
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
          Effect.provide(Logger.layer([logger])),
        );

        expect(error).toBeInstanceOf(EventRegistrationInternalError);
        expect(error.message).toBe(
          'The event time could not be checked. Open the event again and review its current sign-ups and payment status before continuing.',
        );
        expect(error).not.toHaveProperty('cause');
        const diagnostic = logs.find(
          (entry) =>
            entry['operation'] === 'eventRegistration.handlerClock.config',
        );
        expect(diagnostic?.['cause']).toBeInstanceOf(Error);
        expect(diagnostic).toMatchObject({
          cause: {
            message: formatConfigError(new Config.ConfigError(sourceError)),
          },
        });
      }),
  );

  it.effect(
    'maps an invalid configured server clock to a typed scan error',
    () =>
      Effect.gen(function* () {
        const logs: Record<string, unknown>[] = [];
        const logger = Logger.make(({ fiber }) => {
          logs.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
        });
        const databaseLayer = createScanReadDatabaseLayer({
          registration: scannedRegistration,
        });

        const error = yield* eventRegistrationHandlers[
          'events.registrationScanned'
        ](
          { checkInMethod: 'scan', registrationId: 'registration-1' },
          handlerOptions('events.registrationScanned'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              nowIso: 'not-a-date',
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
          Effect.provide(Logger.layer([logger])),
        );

        expect(error['_tag']).toBe('EventRegistrationInternalError');
        expect(error.message).toBe(
          'The event time could not be checked. Open the event again and review its current sign-ups and payment status before continuing.',
        );
        expect(error).not.toHaveProperty('cause');
        const diagnostic = logs.find(
          (entry) => entry['operation'] === 'eventRegistration.handlerClock',
        );
        expect(diagnostic?.['cause']).toBeInstanceOf(Error);
        expect(diagnostic).toMatchObject({
          cause: {
            message: expect.stringContaining(
              'Invalid pinnedNowIso value "not-a-date"',
            ),
          },
        });
      }),
  );

  for (const status of nonConfirmedRegistrationStatuses) {
    it.effect(`disables scan check-in for ${status} registrations`, () =>
      Effect.gen(function* () {
        const databaseLayer = createScanReadDatabaseLayer({
          registration: {
            ...scannedRegistration,
            status,
          },
        });

        const result = yield* eventRegistrationHandlers[
          'events.registrationScanned'
        ](
          { checkInMethod: 'scan', registrationId: 'registration-1' },
          handlerOptions('events.registrationScanned'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(result.allowCheckin).toBe(false);
        expect(result.registrationStatus).toBe(status);
        expect(result.registrationStatusIssue).toBe(true);
        expect(result.sameUserIssue).toBe(false);
      }),
    );
  }

  it.effect(
    'allows scanning remaining guests after the buyer is checked in',
    () =>
      Effect.gen(function* () {
        const databaseLayer = createScanReadDatabaseLayer({
          registration: {
            ...scannedRegistration,
            checkedInGuestCount: 1,
            checkInTime: new Date(),
            guestCount: 2,
          },
        });

        const result = yield* eventRegistrationHandlers[
          'events.registrationScanned'
        ](
          { checkInMethod: 'scan', registrationId: 'registration-1' },
          handlerOptions('events.registrationScanned'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(result.allowCheckin).toBe(true);
        expect(result.alreadyCheckedInIssue).toBe(false);
        expect(result.attendeeCheckedIn).toBe(true);
        expect(result.checkedInGuestCount).toBe(1);
        expect(result.checkInTimingIssue).toBeNull();
        expect(result.guestCount).toBe(2);
        expect(result.remainingGuestCount).toBe(1);
      }),
  );

  it.effect('scanTicket returns the ticket together with its add-ons', () =>
    Effect.gen(function* () {
      const addOn = {
        addOnId: 'addon-1',
        cancellablePurchasedQuantity: 0,
        cancellableQuantity: 0,
        cancellationAvailable: false,
        cancellationBlockedReason: 'permission',
        cancelledQuantity: 0,
        includedQuantity: 1,
        latestFulfillmentEventId: null,
        latestRedemptionEventId: null,
        purchasedQuantity: 0,
        redeemedQuantity: 0,
        redemptionAvailable: true,
        refundAvailability: 'none',
        refundStatus: 'notApplicable',
        registrationAddonId: 'purchase-1',
        remainingQuantity: 1,
        title: 'Lunch',
        totalQuantity: 1,
        undoAvailable: false,
      } as const;
      vi.mocked(getRegistrationAddonFulfillment).mockReturnValueOnce(
        Effect.succeed({
          addOns: [addOn],
          registrationId: 'registration-1',
        }),
      );
      const databaseLayer = createScanReadDatabaseLayer({
        registration: scannedRegistration,
      });

      const result = yield* eventRegistrationHandlers['events.scanTicket'](
        { registrationId: 'registration-1' },
        handlerOptions('events.scanTicket'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(result.addOns).toEqual({ _tag: 'Available', items: [addOn] });
      expect(result.registration).toMatchObject({
        allowCheckin: true,
        registrationOption: { title: 'Participant' },
        user: { firstName: 'Alice', lastName: 'Doe' },
      });
      expect(getRegistrationAddonFulfillment).toHaveBeenLastCalledWith({
        canCancel: false,
        registrationId: 'registration-1',
        tenantId: 'tenant-1',
      });
    }),
  );

  it.effect(
    'scanTicket still returns the ticket when add-ons are unavailable',
    () =>
      Effect.forEach(
        [
          new EventRegistrationConflictError({
            message: 'This ticket has an active transfer.',
          }),
          new EventRegistrationInternalError({
            message: 'The add-ons need administrator review.',
          }),
          new EventRegistrationNotFoundError({
            message: 'The add-ons are no longer available.',
          }),
        ],
        (failure) =>
          Effect.gen(function* () {
            vi.mocked(getRegistrationAddonFulfillment).mockReturnValueOnce(
              Effect.fail(failure),
            );
            const databaseLayer = createScanReadDatabaseLayer({
              registration: scannedRegistration,
            });

            const result = yield* eventRegistrationHandlers[
              'events.scanTicket'
            ](
              { registrationId: 'registration-1' },
              handlerOptions('events.scanTicket'),
            ).pipe(
              Effect.provide(
                createSqlContextLayer({
                  databaseLayer,
                  user: createUser({ permissions: ['events:organizeAll'] }),
                }),
              ),
            );

            // Internal wording is for administrators; the helper gets a
            // plain message and the failure is logged by the handler.
            expect(result.addOns).toEqual({
              _tag: 'Unavailable',
              message:
                failure._tag === 'EventRegistrationInternalError'
                  ? 'Add-ons cannot be shown right now. Contact an Evorto administrator.'
                  : failure.message,
            });
            expect(result.registration).toMatchObject({
              registrationOption: { title: 'Participant' },
            });
          }),
        { discard: true },
      ),
  );

  it.effect('scanTicket reports a missing ticket without loading add-ons', () =>
    Effect.gen(function* () {
      vi.mocked(getRegistrationAddonFulfillment).mockClear();
      const databaseLayer = createScanReadDatabaseLayer({ registration: null });

      const error = yield* eventRegistrationHandlers['events.scanTicket'](
        { registrationId: 'registration-1' },
        handlerOptions('events.scanTicket'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(error['_tag']).toBe('EventRegistrationNotFoundError');
      expect(error.message).toBe(
        'Ticket not found. Check the QR code or ask an organizer for help.',
      );
      expect(getRegistrationAddonFulfillment).not.toHaveBeenCalled();
    }),
  );

  it.effect('scanTicket rejects users who cannot check in this event', () =>
    Effect.gen(function* () {
      vi.mocked(getRegistrationAddonFulfillment).mockClear();
      const databaseLayer = createScanReadDatabaseLayer({
        registration: scannedRegistration,
      });

      const error = yield* eventRegistrationHandlers['events.scanTicket'](
        { registrationId: 'registration-1' },
        handlerOptions('events.scanTicket'),
      ).pipe(
        Effect.flip,
        Effect.provide(createSqlContextLayer({ databaseLayer })),
      );

      expect(error['_tag']).toBe('RpcForbiddenError');
      expect(getRegistrationAddonFulfillment).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    'records check-in and increments the option counter for an organizer',
    () =>
      Effect.forEach(
        ['refund_pending', 'refund_failed'] as const,
        (transferStatus) =>
          Effect.gen(function* () {
            const fixture = createCheckInDatabaseFixture([
              { operation: 'readRegistration', row: checkInRegistration },
              { operation: 'readOrganizerRegistration' },
              { operation: 'BEGIN' },
              { operation: 'lockRegistration', row: checkInRegistration },
              { operation: 'readCheckInOperation' },
              {
                excludedSourceTransferStatus: transferStatus,
                operation: 'lockBlockingTransfer',
              },
              { operation: 'lockEvent', row: checkInEvent },
              {
                guestIncrement: 0,
                operation: 'writeRegistrationCheckIn',
                row: {
                  checkedInGuestCount: 0,
                  checkInTime: new Date(checkInNowIso),
                  id: 'registration-1',
                },
              },
              { operation: 'incrementOptionCheckIns', spotIncrement: 1 },
              { operation: 'insertCheckInOperation' },
              { operation: 'COMMIT' },
              {
                operation: 'readRegistrationScan',
                row: checkInScanRow({
                  checkInTime: new Date(checkInNowIso),
                }),
              },
              { operation: 'readOrganizerRegistration' },
            ]);

            const result = yield* eventRegistrationHandlers[
              'events.checkInRegistration'
            ](
              {
                checkInMethod: 'scan',
                expectedAttendeeCheckedIn: false,
                expectedCheckedInGuestCount: 0,
                guestCheckInCount: 0,
                operationKey: 'operation-1',
                registrationId: 'registration-1',
              },
              handlerOptions('events.checkInRegistration'),
            ).pipe(
              Effect.provide(
                createSqlContextLayer({
                  databaseLayer: fixture.databaseLayer,
                  nowIso: checkInNowIso,
                }),
              ),
            );

            expect(result.alreadyCheckedIn).toBe(false);
            expect(result.checkInTime).toBe(checkInNowIso);
            expect(result.registration).toMatchObject({
              alreadyCheckedInIssue: true,
              attendeeCheckedIn: true,
              checkedInGuestCount: 0,
              remainingGuestCount: 0,
            });
            expect(fixture.writes).toEqual([
              'writeRegistrationCheckIn',
              'incrementOptionCheckIns',
              'insertCheckInOperation',
            ]);
            expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
            fixture.expectComplete();
          }),
        { discard: true },
      ),
  );

  it.effect(
    'rolls back check-in when a transfer becomes active under the registration lock',
    () =>
      Effect.gen(function* () {
        const fixture = createCheckInDatabaseFixture([
          { operation: 'readRegistration', row: checkInRegistration },
          { operation: 'BEGIN' },
          { operation: 'lockRegistration', row: checkInRegistration },
          { operation: 'readCheckInOperation' },
          {
            operation: 'lockBlockingTransfer',
            row: {
              expiresAt: new Date('2100-01-01T00:00:00.000Z'),
              id: 'transfer-race',
              status: 'open',
            },
          },
          { operation: 'ROLLBACK' },
        ]);

        const error = yield* eventRegistrationHandlers[
          'events.checkInRegistration'
        ](
          {
            checkInMethod: 'scan',
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 0,
            operationKey: 'operation-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.checkInRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              nowIso: checkInNowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toContain('active transfer');
        expect(fixture.writes).toEqual([]);
        expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
        fixture.expectComplete();
      }),
  );

  it.effect(
    'rejects check-in when cancellation wins the registration lock',
    () =>
      Effect.gen(function* () {
        const fixture = createCheckInDatabaseFixture([
          { operation: 'readRegistration', row: checkInRegistration },
          { operation: 'BEGIN' },
          {
            operation: 'lockRegistration',
            row: { ...checkInRegistration, status: 'CANCELLED' },
          },
          { operation: 'readCheckInOperation' },
          { operation: 'ROLLBACK' },
        ]);

        const error = yield* eventRegistrationHandlers[
          'events.checkInRegistration'
        ](
          {
            checkInMethod: 'scan',
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 0,
            operationKey: 'operation-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.checkInRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              nowIso: checkInNowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe('This ticket is not ready for check-in.');
        expect(fixture.writes).toEqual([]);
        expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
        fixture.expectComplete();
      }),
  );

  it.effect('replays the stored outcome of a recorded check-in operation', () =>
    Effect.gen(function* () {
      const persistedCheckInTime = new Date('2026-09-18T09:45:00.000Z');
      // Another operation already admitted a second guest after this one.
      const current = {
        ...checkInRegistration,
        checkedInGuestCount: 2,
        checkInTime: persistedCheckInTime,
        guestCount: 2,
      };
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: current },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: current },
        {
          operation: 'readCheckInOperation',
          row: {
            actorUserId: 'scanner-1',
            attendeeCheckedIn: false,
            checkInTime: persistedCheckInTime,
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 1,
          },
        },
        { operation: 'COMMIT' },
        {
          operation: 'readRegistrationScan',
          row: checkInScanRow({
            checkedInGuestCount: 2,
            checkInTime: persistedCheckInTime,
            guestCount: 2,
          }),
        },
      ]);

      const result = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 1,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(result).toEqual({
        alreadyCheckedIn: false,
        checkInTime: '2026-09-18T09:45:00.000Z',
        registration: expect.objectContaining({
          checkedInGuestCount: 2,
          remainingGuestCount: 0,
        }),
      });
      expect(fixture.writes).toEqual([]);
      expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
      fixture.expectComplete();
    }),
  );

  it.effect('replays a recorded check-in operation after check-in closed', () =>
    Effect.gen(function* () {
      const persistedCheckInTime = new Date('2026-09-15T13:45:00.000Z');
      const committed = {
        ...checkInRegistration,
        checkedInGuestCount: 1,
        checkInTime: persistedCheckInTime,
        guestCount: 1,
      };
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: committed },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: committed },
        {
          operation: 'readCheckInOperation',
          row: {
            actorUserId: 'scanner-1',
            attendeeCheckedIn: false,
            checkInTime: persistedCheckInTime,
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 1,
          },
        },
        { operation: 'COMMIT' },
        {
          operation: 'readRegistrationScan',
          row: checkInScanRow({
            checkedInGuestCount: 1,
            checkInTime: persistedCheckInTime,
            guestCount: 1,
          }),
        },
      ]);

      const result = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 1,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            // More than two hours after the event ended: check-in is closed.
            nowIso: '2026-09-15T17:00:00.000Z',
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(result).toEqual({
        alreadyCheckedIn: false,
        checkInTime: '2026-09-15T13:45:00.000Z',
        registration: expect.objectContaining({
          checkedInGuestCount: 1,
          checkInTimingIssue: 'ended',
        }),
      });
      expect(fixture.writes).toEqual([]);
      fixture.expectComplete();
    }),
  );

  it.effect(
    'rejects a recorded operation key reused with a different intent',
    () =>
      Effect.forEach(
        [
          {
            actorUserId: 'scanner-1',
            expected: 0,
            expectedAttendee: false,
            guests: 2,
          },
          {
            actorUserId: 'scanner-1',
            expected: 1,
            expectedAttendee: false,
            guests: 1,
          },
          {
            actorUserId: 'scanner-2',
            expected: 0,
            expectedAttendee: false,
            guests: 1,
          },
          {
            actorUserId: 'scanner-1',
            expected: 0,
            expectedAttendee: true,
            guests: 1,
          },
        ],
        (recorded) =>
          Effect.gen(function* () {
            const persistedCheckInTime = new Date('2026-09-18T09:45:00.000Z');
            const committed = {
              ...checkInRegistration,
              checkedInGuestCount: 1,
              checkInTime: persistedCheckInTime,
              guestCount: 2,
            };
            const fixture = createCheckInDatabaseFixture([
              { operation: 'readRegistration', row: committed },
              { operation: 'BEGIN' },
              { operation: 'lockRegistration', row: committed },
              {
                operation: 'readCheckInOperation',
                row: {
                  actorUserId: recorded.actorUserId,
                  attendeeCheckedIn: false,
                  checkInTime: persistedCheckInTime,
                  expectedAttendeeCheckedIn: recorded.expectedAttendee,
                  expectedCheckedInGuestCount: recorded.expected,
                  guestCheckInCount: recorded.guests,
                },
              },
              { operation: 'ROLLBACK' },
            ]);

            const error = yield* eventRegistrationHandlers[
              'events.checkInRegistration'
            ](
              {
                checkInMethod: 'scan',
                expectedAttendeeCheckedIn: false,
                expectedCheckedInGuestCount: 0,
                guestCheckInCount: 1,
                operationKey: 'operation-1',
                registrationId: 'registration-1',
              },
              handlerOptions('events.checkInRegistration'),
            ).pipe(
              Effect.flip,
              Effect.provide(
                createSqlContextLayer({
                  databaseLayer: fixture.databaseLayer,
                  nowIso: checkInNowIso,
                  user: createUser({ permissions: ['events:organizeAll'] }),
                }),
              ),
            );

            expect(error['_tag']).toBe('EventRegistrationConflictError');
            expect(error.message).toBe(
              'This check-in request does not match the one already recorded. Reload the ticket and confirm again.',
            );
            expect(fixture.writes).toEqual([]);
            expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
            fixture.expectComplete();
          }),
        { discard: true },
      ),
  );

  it.effect(
    'reports a committed check-in as success when the ticket read fails afterwards',
    () =>
      Effect.gen(function* () {
        const registration = { ...checkInRegistration, guestCount: 1 };
        const fixture = createCheckInDatabaseFixture([
          { operation: 'readRegistration', row: registration },
          { operation: 'BEGIN' },
          { operation: 'lockRegistration', row: registration },
          { operation: 'readCheckInOperation' },
          { operation: 'lockBlockingTransfer' },
          { operation: 'lockEvent', row: checkInEvent },
          {
            guestIncrement: 1,
            operation: 'writeRegistrationCheckIn',
            row: {
              checkedInGuestCount: 1,
              checkInTime: new Date(checkInNowIso),
              id: 'registration-1',
            },
          },
          { operation: 'incrementOptionCheckIns', spotIncrement: 2 },
          { operation: 'insertCheckInOperation' },
          { operation: 'COMMIT' },
          { operation: 'failRegistrationScan' },
        ]);

        const result = yield* eventRegistrationHandlers[
          'events.checkInRegistration'
        ](
          {
            checkInMethod: 'scan',
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 1,
            operationKey: 'operation-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.checkInRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              nowIso: checkInNowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        // The scripted post-commit ticket read fails; the committed check-in
        // is still reported.
        expect(result).toEqual({
          alreadyCheckedIn: false,
          checkInTime: checkInNowIso,
          registration: null,
        });
        expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
        expect(fixture.writes).toEqual([
          'writeRegistrationCheckIn',
          'incrementOptionCheckIns',
          'insertCheckInOperation',
        ]);
        // The read was attempted after COMMIT and consumed its step.
        fixture.expectComplete();
      }),
  );

  it.effect('rejects a check-in from a stale ticket view', () =>
    Effect.gen(function* () {
      const registration = { ...checkInRegistration, guestCount: 3 };
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: registration },
        { operation: 'BEGIN' },
        {
          operation: 'lockRegistration',
          row: {
            ...registration,
            checkedInGuestCount: 1,
            checkInTime: new Date('2026-09-18T09:45:00.000Z'),
          },
        },
        { operation: 'readCheckInOperation' },
        { operation: 'lockBlockingTransfer' },
        { operation: 'lockEvent', row: checkInEvent },
        { operation: 'ROLLBACK' },
      ]);

      const error = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 2,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(error['_tag']).toBe('EventRegistrationConflictError');
      expect(error.message).toBe(
        'This ticket changed on another device. Review the current check-in count, then confirm again.',
      );
      expect(fixture.writes).toEqual([]);
      expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
      fixture.expectComplete();
    }),
  );

  it.effect('rejects a negative expected check-in count before reading', () =>
    Effect.gen(function* () {
      const fixture = createCheckInDatabaseFixture([]);

      const error = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: -1,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(error['_tag']).toBe('EventRegistrationConflictError');
      expect(error.message).toBe('Reload the ticket and try again.');
      expect(fixture.commands).toEqual([]);
      fixture.expectComplete();
    }),
  );

  it.effect('records selected guest check-ins with the attendee check-in', () =>
    Effect.gen(function* () {
      const registration = { ...checkInRegistration, guestCount: 2 };
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: registration },
        { operation: 'readOrganizerRegistration' },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: registration },
        { operation: 'readCheckInOperation' },
        { operation: 'lockBlockingTransfer' },
        { operation: 'lockEvent', row: checkInEvent },
        {
          guestIncrement: 2,
          operation: 'writeRegistrationCheckIn',
          row: {
            checkedInGuestCount: 2,
            checkInTime: new Date(checkInNowIso),
            id: 'registration-1',
          },
        },
        { operation: 'incrementOptionCheckIns', spotIncrement: 3 },
        { operation: 'insertCheckInOperation' },
        { operation: 'COMMIT' },
        {
          operation: 'readRegistrationScan',
          row: checkInScanRow({
            checkedInGuestCount: 2,
            checkInTime: new Date(checkInNowIso),
            guestCount: 2,
          }),
        },
        { operation: 'readOrganizerRegistration' },
      ]);

      const result = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 2,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
          }),
        ),
      );

      expect(result.alreadyCheckedIn).toBe(false);
      expect(result.checkInTime).toBe(checkInNowIso);
      expect(result.registration).toMatchObject({
        checkedInGuestCount: 2,
        guestCount: 2,
        remainingGuestCount: 0,
      });
      expect(fixture.writes).toEqual([
        'writeRegistrationCheckIn',
        'incrementOptionCheckIns',
        'insertCheckInOperation',
      ]);
      expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
      fixture.expectComplete();
    }),
  );

  it.effect(
    'rejects negative guest check-in counts before reading registration state',
    () =>
      Effect.gen(function* () {
        const fixture = createCheckInDatabaseFixture([]);

        const error = yield* eventRegistrationHandlers[
          'events.checkInRegistration'
        ](
          {
            checkInMethod: 'scan',
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: -1,
            operationKey: 'operation-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.checkInRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              nowIso: checkInNowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe(
          'Enter a whole number of guests, starting at zero.',
        );
        expect(fixture.commands).toEqual([]);
        fixture.expectComplete();
      }),
  );

  it.effect(
    'rejects guest check-in counts above remaining guests before writing',
    () =>
      Effect.gen(function* () {
        const partial = {
          ...checkInRegistration,
          checkedInGuestCount: 1,
          checkInTime: new Date('2026-09-18T09:45:00.000Z'),
          guestCount: 2,
        };
        const fixture = createCheckInDatabaseFixture([
          { operation: 'readRegistration', row: partial },
          { operation: 'BEGIN' },
          { operation: 'lockRegistration', row: partial },
          { operation: 'readCheckInOperation' },
          { operation: 'lockBlockingTransfer' },
          { operation: 'lockEvent', row: checkInEvent },
          { operation: 'ROLLBACK' },
        ]);

        const error = yield* eventRegistrationHandlers[
          'events.checkInRegistration'
        ](
          {
            checkInMethod: 'scan',
            expectedAttendeeCheckedIn: true,
            expectedCheckedInGuestCount: 1,
            guestCheckInCount: 2,
            operationKey: 'operation-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.checkInRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              nowIso: checkInNowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe('Enter no more than 1 additional guest.');
        expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
        fixture.expectComplete();
      }),
  );

  it.effect('rejects check-in before the pre-start window opens', () =>
    Effect.gen(function* () {
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: checkInRegistration },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: checkInRegistration },
        { operation: 'readCheckInOperation' },
        { operation: 'lockBlockingTransfer' },
        {
          operation: 'lockEvent',
          row: {
            end: new Date('2026-09-15T15:00:00.000Z'),
            start: new Date('2026-09-15T14:00:00.000Z'),
          },
        },
        { operation: 'COMMIT' },
      ]);

      const error = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(error).toBeInstanceOf(EventCheckInUnavailableError);
      expect(error).toMatchObject({
        message: 'Check-in opens one hour before this event starts',
        reason: 'notOpen',
      });
      expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
      expect(fixture.writes).toEqual([]);
      fixture.expectComplete();
    }),
  );

  it.effect('rejects check-in after the two-hour post-event grace period', () =>
    Effect.gen(function* () {
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: checkInRegistration },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: checkInRegistration },
        { operation: 'readCheckInOperation' },
        { operation: 'lockBlockingTransfer' },
        {
          operation: 'lockEvent',
          row: {
            end: new Date('2026-09-15T09:00:00.000Z'),
            start: new Date('2026-09-15T07:00:00.000Z'),
          },
        },
        { operation: 'COMMIT' },
      ]);

      const error = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(error).toBeInstanceOf(EventCheckInUnavailableError);
      expect(error).toMatchObject({
        message: 'Check-in closed two hours after this event ended',
        reason: 'ended',
      });
      expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
      expect(fixture.writes).toEqual([]);
      fixture.expectComplete();
    }),
  );

  it.effect('checks the current time after waiting for the locked event', () =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          vi.useFakeTimers({ toFake: ['Date'] });
          vi.setSystemTime(new Date('2026-09-15T15:59:59.999Z'));
        }),
        () => Effect.sync(() => vi.useRealTimers()),
      );
      const eventLockStarted = yield* Deferred.make<undefined>();
      const releaseEventLock = yield* Deferred.make<undefined>();
      const fixture = createCheckInDatabaseFixture(
        [
          { operation: 'readRegistration', row: checkInRegistration },
          { operation: 'BEGIN' },
          { operation: 'lockRegistration', row: checkInRegistration },
          { operation: 'readCheckInOperation' },
          { operation: 'lockBlockingTransfer' },
          { operation: 'lockEvent', row: checkInEvent },
          { operation: 'COMMIT' },
        ],
        Deferred.succeed(eventLockStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseEventLock)),
        ),
      );
      const checkIn = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.exit,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
        Effect.forkChild,
      );

      yield* Deferred.await(eventLockStarted).pipe(
        Effect.raceFirst(
          Fiber.join(checkIn).pipe(
            Effect.flatMap((exit) =>
              Effect.die(
                new Error('Check-in completed before the event lock wait', {
                  cause: exit,
                }),
              ),
            ),
          ),
        ),
      );
      vi.setSystemTime(new Date('2026-09-15T16:00:00.001Z'));
      yield* Deferred.succeed(releaseEventLock, undefined);
      const exit = yield* Fiber.join(checkIn);

      expect(Exit.isFailure(exit)).toBe(true);
      if (!Exit.isFailure(exit)) {
        throw new Error('Expected check-in to close while the query waited');
      }
      const error = Cause.squash(exit.cause);
      expect(error).toBeInstanceOf(EventCheckInUnavailableError);
      expect(error).toMatchObject({
        message: 'Check-in closed two hours after this event ended',
        reason: 'ended',
      });
      expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
      expect(fixture.writes).toEqual([]);
      fixture.expectComplete();
    }).pipe(Effect.scoped),
  );

  it.effect('treats duplicate check-in as an idempotent success', () =>
    Effect.gen(function* () {
      const checkInTime = new Date('2026-09-18T09:45:00.000Z');
      const registration = { ...checkInRegistration, checkInTime };
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: registration },
        { operation: 'readOrganizerRegistration' },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: registration },
        { operation: 'readCheckInOperation' },
        { operation: 'lockBlockingTransfer' },
        { operation: 'lockEvent', row: checkInEvent },
        { operation: 'insertCheckInOperation' },
        { operation: 'COMMIT' },
        {
          operation: 'readRegistrationScan',
          row: checkInScanRow({ checkInTime }),
        },
        { operation: 'readOrganizerRegistration' },
      ]);

      const result = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
          }),
        ),
      );

      expect(result).toEqual({
        alreadyCheckedIn: true,
        checkInTime: '2026-09-18T09:45:00.000Z',
        registration: expect.objectContaining({
          attendeeCheckedIn: true,
          checkedInGuestCount: 0,
        }),
      });
      expect(fixture.commands).toEqual(['BEGIN', 'COMMIT']);
      // The no-op is stored so a lost response can be replayed later.
      expect(fixture.writes).toEqual(['insertCheckInOperation']);
      expect(fixture.inserts).toHaveLength(1);
      expect(fixture.inserts[0]).toEqual(
        expect.arrayContaining(['scanner-1', 'operation-1', 'registration-1']),
      );
      fixture.expectComplete();
    }),
  );

  it.effect('replays a stored attendee-only no-op after check-in closed', () =>
    Effect.gen(function* () {
      const persistedCheckInTime = new Date('2026-09-15T12:45:00.000Z');
      const registration = {
        ...checkInRegistration,
        checkInTime: persistedCheckInTime,
      };
      const fixture = createCheckInDatabaseFixture([
        { operation: 'readRegistration', row: registration },
        { operation: 'BEGIN' },
        { operation: 'lockRegistration', row: registration },
        {
          operation: 'readCheckInOperation',
          row: {
            actorUserId: 'scanner-1',
            attendeeCheckedIn: false,
            checkInTime: persistedCheckInTime,
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 0,
          },
        },
        { operation: 'COMMIT' },
        {
          operation: 'readRegistrationScan',
          row: checkInScanRow({ checkInTime: persistedCheckInTime }),
        },
      ]);

      const result = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            // More than two hours after the event ended: check-in is closed.
            nowIso: '2026-09-15T17:00:00.000Z',
            user: createUser({ permissions: ['events:organizeAll'] }),
          }),
        ),
      );

      expect(result.alreadyCheckedIn).toBe(true);
      expect(result.checkInTime).toBe('2026-09-15T12:45:00.000Z');
      expect(fixture.writes).toEqual([]);
      fixture.expectComplete();
    }),
  );

  it.effect('rejects guests from a stale attendee view', () =>
    Effect.forEach(
      [
        // Another helper admitted the attendee after this view loaded.
        { current: true, expected: false, guests: 1 },
        // The attendee was never admitted although the view says so.
        { current: false, expected: true, guests: 0 },
        { current: false, expected: true, guests: 1 },
      ],
      (scenario) =>
        Effect.gen(function* () {
          const registration = {
            ...checkInRegistration,
            checkInTime: scenario.current
              ? new Date('2026-09-15T12:40:00.000Z')
              : null,
            guestCount: 2,
          };
          const fixture = createCheckInDatabaseFixture([
            { operation: 'readRegistration', row: registration },
            { operation: 'BEGIN' },
            { operation: 'lockRegistration', row: registration },
            { operation: 'readCheckInOperation' },
            { operation: 'lockBlockingTransfer' },
            { operation: 'lockEvent', row: checkInEvent },
            { operation: 'ROLLBACK' },
          ]);

          const error = yield* eventRegistrationHandlers[
            'events.checkInRegistration'
          ](
            {
              checkInMethod: 'scan',
              expectedAttendeeCheckedIn: scenario.expected,
              expectedCheckedInGuestCount: 0,
              guestCheckInCount: scenario.guests,
              operationKey: 'operation-1',
              registrationId: 'registration-1',
            },
            handlerOptions('events.checkInRegistration'),
          ).pipe(
            Effect.flip,
            Effect.provide(
              createSqlContextLayer({
                databaseLayer: fixture.databaseLayer,
                nowIso: checkInNowIso,
                user: createUser({ permissions: ['events:organizeAll'] }),
              }),
            ),
          );

          expect(error['_tag']).toBe('EventRegistrationConflictError');
          expect(error.message).toBe(
            'This ticket changed on another device. Review the current check-in count, then confirm again.',
          );
          expect(fixture.writes).toEqual([]);
          expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
          fixture.expectComplete();
        }),
      { discard: true },
    ),
  );

  it.effect('rejects users checking in their own registration', () =>
    Effect.gen(function* () {
      const fixture = createCheckInDatabaseFixture([
        {
          operation: 'readRegistration',
          row: { ...checkInRegistration, userId: 'scanner-1' },
        },
        { operation: 'readOrganizerRegistration' },
      ]);

      const error = yield* eventRegistrationHandlers[
        'events.checkInRegistration'
      ](
        {
          checkInMethod: 'scan',
          expectedAttendeeCheckedIn: false,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 0,
          operationKey: 'operation-1',
          registrationId: 'registration-1',
        },
        handlerOptions('events.checkInRegistration'),
      ).pipe(
        Effect.flip,
        Effect.provide(
          createSqlContextLayer({
            databaseLayer: fixture.databaseLayer,
            nowIso: checkInNowIso,
          }),
        ),
      );

      expect(error['_tag']).toBe('EventRegistrationConflictError');
      expect(error.message).toBe(
        'Ask another organizer to check in this ticket.',
      );
      fixture.expectComplete();
    }),
  );

  for (const status of nonConfirmedRegistrationStatuses) {
    it.effect(`rejects direct check-in for ${status} registrations`, () =>
      Effect.gen(function* () {
        const fixture = createCheckInDatabaseFixture([
          {
            operation: 'readRegistration',
            row: { ...checkInRegistration, status },
          },
          { operation: 'BEGIN' },
          {
            operation: 'lockRegistration',
            row: { ...checkInRegistration, status },
          },
          { operation: 'readCheckInOperation' },
          { operation: 'ROLLBACK' },
        ]);

        const error = yield* eventRegistrationHandlers[
          'events.checkInRegistration'
        ](
          {
            checkInMethod: 'scan',
            expectedAttendeeCheckedIn: false,
            expectedCheckedInGuestCount: 0,
            guestCheckInCount: 0,
            operationKey: 'operation-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.checkInRegistration'),
        ).pipe(
          Effect.flip,
          Effect.provide(
            createSqlContextLayer({
              databaseLayer: fixture.databaseLayer,
              nowIso: checkInNowIso,
              user: createUser({ permissions: ['events:organizeAll'] }),
            }),
          ),
        );

        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe('This ticket is not ready for check-in.');
        expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
        fixture.expectComplete();
      }),
    );
  }
});

describe('manual check-in access', () => {
  const manualLookup = ({
    checkInMethod,
    organizerRegistration,
    permissions,
  }: {
    checkInMethod: 'manual' | 'scan';
    organizerRegistration: boolean;
    permissions: readonly Permission[];
  }) =>
    eventRegistrationHandlers['events.registrationScanned'](
      { checkInMethod, registrationId: 'registration-1' },
      handlerOptions('events.registrationScanned'),
    ).pipe(
      Effect.provide(
        createSqlContextLayer({
          databaseLayer: createScanReadDatabaseLayer({
            organizerRegistration,
            registration: scannedRegistration,
          }),
          user: createUser({ permissions }),
        }),
      ),
    );

  it.effect(
    'looks up a ticket manually for an event organizer with access',
    () =>
      Effect.gen(function* () {
        const result = yield* manualLookup({
          checkInMethod: 'manual',
          organizerRegistration: true,
          permissions: ['events:checkInManually'],
        });
        expect(result.allowCheckin).toBe(true);
        expect(result.user.id).toBe(scannedRegistration.userId);
      }),
  );

  it.effect('keeps scan lookups available without the manual permission', () =>
    Effect.gen(function* () {
      const result = yield* manualLookup({
        checkInMethod: 'scan',
        organizerRegistration: true,
        permissions: [],
      });
      expect(result.allowCheckin).toBe(true);
    }),
  );

  it.effect('refuses a manual lookup without the manual permission', () =>
    Effect.gen(function* () {
      const error = yield* manualLookup({
        checkInMethod: 'manual',
        organizerRegistration: true,
        permissions: [],
      }).pipe(Effect.flip);
      expect(error['_tag']).toBe('RpcForbiddenError');
      expect(error).toMatchObject({
        message: 'Missing required manual check-in access',
        permission: 'events:checkInManually',
      });
    }),
  );

  it.effect(
    'keeps the event access error when the permission holder organizes another event',
    () =>
      Effect.gen(function* () {
        const error = yield* manualLookup({
          checkInMethod: 'manual',
          organizerRegistration: false,
          permissions: ['events:checkInManually'],
        }).pipe(Effect.flip);
        expect(error['_tag']).toBe('RpcForbiddenError');
        expect(error).toMatchObject({
          message: 'Missing required event check-in access',
          permission: 'events:organizeAll',
        });
      }),
  );

  it.effect('allows a manual lookup with organizeAll and the permission', () =>
    Effect.gen(function* () {
      const result = yield* manualLookup({
        checkInMethod: 'manual',
        organizerRegistration: false,
        permissions: ['events:organizeAll', 'events:checkInManually'],
      });
      expect(result.allowCheckin).toBe(true);
    }),
  );

  it.effect('refuses a manual lookup with organizeAll but no permission', () =>
    Effect.gen(function* () {
      const error = yield* manualLookup({
        checkInMethod: 'manual',
        organizerRegistration: false,
        permissions: ['events:organizeAll'],
      }).pipe(Effect.flip);
      expect(error).toMatchObject({ permission: 'events:checkInManually' });
    }),
  );

  const manualCheckIn = ({
    checkInMethod = 'manual',
    expectedAttendeeCheckedIn = false,
    expectedCheckedInGuestCount = 0,
    expectedUserId = checkInRegistration.userId,
    guestCheckInCount = 0,
    permissions,
    steps,
  }: {
    checkInMethod?: 'manual' | 'scan';
    expectedAttendeeCheckedIn?: boolean;
    expectedCheckedInGuestCount?: number;
    expectedUserId?: string;
    guestCheckInCount?: number;
    permissions: readonly Permission[];
    steps: readonly CheckInDatabaseStep[];
  }) => {
    const fixture = createCheckInDatabaseFixture(steps);
    const effect = eventRegistrationHandlers['events.checkInRegistration'](
      {
        ...(checkInMethod === 'manual'
          ? { checkInMethod, expectedUserId }
          : { checkInMethod }),
        expectedAttendeeCheckedIn,
        expectedCheckedInGuestCount,
        guestCheckInCount,
        operationKey: 'operation-1',
        registrationId: 'registration-1',
      },
      handlerOptions('events.checkInRegistration'),
    ).pipe(
      Effect.provide(
        createSqlContextLayer({
          databaseLayer: fixture.databaseLayer,
          nowIso: checkInNowIso,
          user: createUser({ permissions }),
        }),
      ),
    );
    return { effect, fixture };
  };

  /**
   * The locked write, the stored operation and the read after commit. That
   * read checks event access again, which needs the organizer lookup unless
   * the user has `events:organizeAll`.
   */
  const checkInWriteSteps = (
    registration: CheckInRegistrationRow,
    { organizerLookup = true }: { organizerLookup?: boolean } = {},
  ): readonly CheckInDatabaseStep[] => [
    { operation: 'BEGIN' },
    { operation: 'lockRegistration', row: registration },
    { operation: 'readCheckInOperation' },
    { operation: 'lockBlockingTransfer' },
    { operation: 'lockEvent', row: checkInEvent },
    {
      guestIncrement: 0,
      operation: 'writeRegistrationCheckIn',
      row: {
        checkedInGuestCount: 0,
        checkInTime: new Date(checkInNowIso),
        id: 'registration-1',
      },
    },
    { operation: 'incrementOptionCheckIns', spotIncrement: 1 },
    { operation: 'insertCheckInOperation' },
    { operation: 'COMMIT' },
    {
      operation: 'readRegistrationScan',
      row: checkInScanRow({ checkInTime: new Date(checkInNowIso) }),
    },
    ...(organizerLookup
      ? [{ operation: 'readOrganizerRegistration' } as const]
      : []),
  ];

  it.effect('checks in manually for an event organizer with access', () =>
    Effect.gen(function* () {
      const { effect, fixture } = manualCheckIn({
        permissions: ['events:checkInManually'],
        steps: [
          { operation: 'readRegistration', row: checkInRegistration },
          { operation: 'readOrganizerRegistration' },
          ...checkInWriteSteps(checkInRegistration),
        ],
      });
      const result = yield* effect;
      expect(result.alreadyCheckedIn).toBe(false);
      expect(result.checkInTime).toBe(checkInNowIso);
      expect(result.registration?.user.id).toBe(checkInRegistration.userId);
      expect(fixture.writes).toEqual([
        'writeRegistrationCheckIn',
        'incrementOptionCheckIns',
        'insertCheckInOperation',
      ]);
      fixture.expectComplete();
    }),
  );

  it.effect('keeps scan check-in available without the manual permission', () =>
    Effect.gen(function* () {
      const { effect, fixture } = manualCheckIn({
        checkInMethod: 'scan',
        permissions: [],
        steps: [
          { operation: 'readRegistration', row: checkInRegistration },
          { operation: 'readOrganizerRegistration' },
          ...checkInWriteSteps(checkInRegistration),
        ],
      });
      const result = yield* effect;
      expect(result.alreadyCheckedIn).toBe(false);
      fixture.expectComplete();
    }),
  );

  it.effect(
    'refuses manual check-in without the permission and writes nothing',
    () =>
      Effect.gen(function* () {
        const { effect, fixture } = manualCheckIn({
          permissions: [],
          steps: [
            { operation: 'readRegistration', row: checkInRegistration },
            { operation: 'readOrganizerRegistration' },
          ],
        });
        const error = yield* effect.pipe(Effect.flip);
        expect(error['_tag']).toBe('RpcForbiddenError');
        expect(error).toMatchObject({
          message: 'Missing required manual check-in access',
          permission: 'events:checkInManually',
        });
        expect(fixture.writes).toEqual([]);
        expect(fixture.commands).toEqual([]);
        fixture.expectComplete();
      }),
  );

  it.effect(
    'keeps the event access error for manual check-in at another event',
    () =>
      Effect.gen(function* () {
        const { effect, fixture } = manualCheckIn({
          permissions: ['events:checkInManually'],
          steps: [
            { operation: 'readRegistration', row: checkInRegistration },
            { operation: 'readOrganizerRegistration', organizer: false },
          ],
        });
        const error = yield* effect.pipe(Effect.flip);
        expect(error['_tag']).toBe('RpcForbiddenError');
        expect(error).toMatchObject({
          message: 'Missing required event check-in access',
          permission: 'events:organizeAll',
        });
        expect(fixture.writes).toEqual([]);
        fixture.expectComplete();
      }),
  );

  it.effect('allows manual check-in with organizeAll and the permission', () =>
    Effect.gen(function* () {
      const { effect, fixture } = manualCheckIn({
        permissions: ['events:organizeAll', 'events:checkInManually'],
        steps: [
          { operation: 'readRegistration', row: checkInRegistration },
          ...checkInWriteSteps(checkInRegistration, {
            organizerLookup: false,
          }),
        ],
      });
      const result = yield* effect;
      expect(result.alreadyCheckedIn).toBe(false);
      fixture.expectComplete();
    }),
  );

  it.effect('refuses manual check-in with organizeAll but no permission', () =>
    Effect.gen(function* () {
      const { effect, fixture } = manualCheckIn({
        permissions: ['events:organizeAll'],
        steps: [{ operation: 'readRegistration', row: checkInRegistration }],
      });
      const error = yield* effect.pipe(Effect.flip);
      expect(error).toMatchObject({ permission: 'events:checkInManually' });
      expect(fixture.writes).toEqual([]);
      fixture.expectComplete();
    }),
  );

  it.effect(
    'checks in later guests manually and keeps the first check-in time',
    () =>
      Effect.gen(function* () {
        const firstCheckIn = new Date('2026-09-15T12:05:00.000Z');
        const registration: CheckInRegistrationRow = {
          ...checkInRegistration,
          checkedInGuestCount: 0,
          checkInTime: firstCheckIn,
          guestCount: 2,
        };
        const { effect, fixture } = manualCheckIn({
          expectedAttendeeCheckedIn: true,
          expectedCheckedInGuestCount: 0,
          guestCheckInCount: 2,
          permissions: ['events:checkInManually'],
          steps: [
            { operation: 'readRegistration', row: registration },
            { operation: 'readOrganizerRegistration' },
            { operation: 'BEGIN' },
            { operation: 'lockRegistration', row: registration },
            { operation: 'readCheckInOperation' },
            { operation: 'lockBlockingTransfer' },
            { operation: 'lockEvent', row: checkInEvent },
            {
              guestIncrement: 2,
              operation: 'writeRegistrationCheckIn',
              preservesCheckInTime: true,
              row: {
                checkedInGuestCount: 2,
                checkInTime: firstCheckIn,
                id: 'registration-1',
              },
            },
            { operation: 'incrementOptionCheckIns', spotIncrement: 2 },
            { operation: 'insertCheckInOperation' },
            { operation: 'COMMIT' },
            {
              operation: 'readRegistrationScan',
              row: checkInScanRow({
                checkedInGuestCount: 2,
                checkInTime: firstCheckIn,
                guestCount: 2,
              }),
            },
            { operation: 'readOrganizerRegistration' },
            { operation: 'readGuestArrivals' },
          ],
        });
        const result = yield* effect;
        expect(result.alreadyCheckedIn).toBe(false);
        expect(result.checkInTime).toBe(firstCheckIn.toISOString());
        expect(result.registration).toMatchObject({
          attendeeCheckedIn: true,
          checkedInGuestCount: 2,
          checkInHistory: {
            attendeeCheckedInAt: firstCheckIn.toISOString(),
            guestArrivals: [{ checkedInAt: checkInNowIso, guestCount: 2 }],
          },
          remainingGuestCount: 0,
        });
        fixture.expectComplete();
      }),
  );

  it.effect(
    'checks in manually when the expected attendee owns the ticket',
    () =>
      Effect.gen(function* () {
        const { effect, fixture } = manualCheckIn({
          expectedUserId: checkInRegistration.userId,
          permissions: ['events:checkInManually'],
          steps: [
            { operation: 'readRegistration', row: checkInRegistration },
            { operation: 'readOrganizerRegistration' },
            ...checkInWriteSteps(checkInRegistration),
          ],
        });
        const result = yield* effect;
        expect(result.alreadyCheckedIn).toBe(false);
        fixture.expectComplete();
      }),
  );

  it.effect(
    'refuses a manual check-in after the ticket moved to someone else',
    () =>
      Effect.gen(function* () {
        const { effect, fixture } = manualCheckIn({
          expectedUserId: 'previous-owner',
          permissions: ['events:checkInManually'],
          steps: [
            { operation: 'readRegistration', row: checkInRegistration },
            { operation: 'readOrganizerRegistration' },
          ],
        });
        const error = yield* effect.pipe(Effect.flip);
        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe(
          'This ticket now belongs to someone else. No change was made. Check the sign-up list again.',
        );
        expect(fixture.writes).toEqual([]);
        expect(fixture.commands).toEqual([]);
        fixture.expectComplete();
      }),
  );

  it.effect(
    'refuses a manual check-in when the ticket moves before the lock',
    () =>
      Effect.gen(function* () {
        const { effect, fixture } = manualCheckIn({
          expectedUserId: checkInRegistration.userId,
          permissions: ['events:checkInManually'],
          steps: [
            { operation: 'readRegistration', row: checkInRegistration },
            { operation: 'readOrganizerRegistration' },
            { operation: 'BEGIN' },
            {
              operation: 'lockRegistration',
              row: { ...checkInRegistration, userId: 'transfer-recipient' },
            },
            { operation: 'readCheckInOperation' },
            { operation: 'ROLLBACK' },
          ],
        });
        const error = yield* effect.pipe(Effect.flip);
        expect(error['_tag']).toBe('EventRegistrationConflictError');
        expect(error.message).toBe(
          'This ticket now belongs to someone else. No change was made. Check the sign-up list again.',
        );
        expect(fixture.writes).toEqual([]);
        expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
        fixture.expectComplete();
      }),
  );

  it.effect('enforces the guest limit for manual guest-only check-in', () =>
    Effect.gen(function* () {
      const registration: CheckInRegistrationRow = {
        ...checkInRegistration,
        checkedInGuestCount: 1,
        checkInTime: new Date('2026-09-15T12:05:00.000Z'),
        guestCount: 2,
      };
      const { effect, fixture } = manualCheckIn({
        expectedAttendeeCheckedIn: true,
        expectedCheckedInGuestCount: 1,
        guestCheckInCount: 2,
        permissions: ['events:checkInManually'],
        steps: [
          { operation: 'readRegistration', row: registration },
          { operation: 'readOrganizerRegistration' },
          { operation: 'BEGIN' },
          { operation: 'lockRegistration', row: registration },
          { operation: 'readCheckInOperation' },
          { operation: 'lockBlockingTransfer' },
          { operation: 'lockEvent', row: checkInEvent },
          { operation: 'ROLLBACK' },
        ],
      });
      const error = yield* effect.pipe(Effect.flip);
      expect(error['_tag']).toBe('EventRegistrationConflictError');
      expect(error.message).toBe('Enter no more than 1 additional guest.');
      expect(fixture.writes).toEqual([]);
      expect(fixture.commands).toEqual(['BEGIN', 'ROLLBACK']);
      fixture.expectComplete();
    }),
  );
});

describe('organizer management handlers', () => {
  const managerPermissions = [
    'events:organizeAll',
    'users:viewAll',
    'organizers:modify',
  ] as const;
  const unusedDatabase = createRegistrationDatabaseTestLayer({
    executeValues: (statement) =>
      Effect.die(new Error(`Unexpected SQL: ${statement}`)),
  });

  interface AddOrganizerCall {
    readonly eventId: string;
    readonly registrationOptionId: string;
    readonly tenantId: string;
    readonly userId: string;
  }

  const addOrganizer = ({
    authenticated = true,
    calls = [],
    permissions,
  }: {
    authenticated?: boolean;
    calls?: AddOrganizerCall[];
    permissions: readonly Permission[];
  }) =>
    eventRegistrationHandlers['events.addOrganizer'](
      {
        eventId: 'event-1',
        registrationOptionId: 'option-1',
        userId: 'member-1',
      },
      handlerOptions('events.addOrganizer'),
    ).pipe(
      Effect.provide(
        Layer.succeed(EventRegistrationService, {
          addOrganizer: (input) => {
            calls.push({
              eventId: input.eventId,
              registrationOptionId: input.registrationOptionId,
              tenantId: input.tenant.id,
              userId: input.userId,
            });
            return Effect.void;
          },
          approveManualRegistration: () => Effect.die('unused'),
          joinWaitlist: () => Effect.die('unused'),
          registerForEvent: () => Effect.die('unused'),
        }),
      ),
      Effect.provide(
        createSqlContextLayer({
          authenticated,
          databaseLayer: unusedDatabase,
          user: createUser({ permissions }),
        }),
      ),
    );

  it.effect('refuses anonymous callers when adding an organizer', () =>
    Effect.gen(function* () {
      const calls: AddOrganizerCall[] = [];
      const error = yield* addOrganizer({
        authenticated: false,
        calls,
        permissions: [],
      }).pipe(Effect.flip);

      expect(error['_tag']).toBe('RpcUnauthorizedError');
      expect(calls).toEqual([]);
    }),
  );

  it.effect(
    'refuses members without events:organizeAll when adding an organizer',
    () =>
      Effect.gen(function* () {
        const calls: AddOrganizerCall[] = [];
        // Check-in access for confirmed organizers does not extend to this.
        const error = yield* addOrganizer({
          calls,
          permissions: ['events:checkInManually', 'events:cancelRegistrations'],
        }).pipe(Effect.flip);

        expect(error['_tag']).toBe('RpcForbiddenError');
        expect(error).toMatchObject({ permission: 'events:organizeAll' });
        expect(calls).toEqual([]);
      }),
  );

  it.effect('delegates with all three organizer management grants', () =>
    Effect.gen(function* () {
      const calls: AddOrganizerCall[] = [];

      yield* addOrganizer({ calls, permissions: managerPermissions });

      expect(calls).toEqual([
        {
          eventId: 'event-1',
          registrationOptionId: 'option-1',
          tenantId: tenant.id,
          userId: 'member-1',
        },
      ]);
    }),
  );

  const removeOrganizer = ({
    authenticated = true,
    permissions,
    registrationRows = [],
  }: {
    authenticated?: boolean;
    permissions: readonly Permission[];
    registrationRows?: readonly (readonly unknown[])[];
  }) =>
    eventRegistrationHandlers['events.removeOrganizer'](
      {
        eventId: 'event-1',
        expectedUserId: 'member-1',
        registrationId: 'registration-1',
      },
      handlerOptions('events.removeOrganizer'),
    ).pipe(
      Effect.provide(
        createSqlContextLayer({
          authenticated,
          databaseLayer: createRegistrationDatabaseTestLayer({
            executeValues: (statement, parameters) =>
              Effect.sync(() => {
                if (statement.includes(' from "event_registrations" as "d0"')) {
                  expect(parameters).toContain('registration-1');
                  expect(parameters).toContain('member-1');
                  expect(parameters).toContain('event-1');
                  expect(parameters).toContain(tenant.id);
                  return registrationRows.map((row) => [...row]);
                }
                throw new Error(`Unexpected SQL: ${statement}`);
              }),
          }),
          user: createUser({ permissions }),
        }),
      ),
      Effect.flip,
    );

  const registrationRow = ({
    organizing = true,
    status = 'CONFIRMED',
  }: {
    organizing?: boolean;
    status?: string;
  }) => ['registration-1', status, { organizingRegistration: organizing }];

  const removeWithCancellationAccess = (
    databaseLayer: ReturnType<
      typeof createPaidCancellationDatabase
    >['databaseLayer'],
    stripe: Stripe,
  ) =>
    eventRegistrationHandlers['events.removeOrganizer'](
      {
        eventId: 'event-1',
        expectedUserId: 'attendee-1',
        registrationId: 'registration-1',
      },
      handlerOptions('events.removeOrganizer'),
    ).pipe(
      Effect.provide(
        createSqlContextLayer({
          databaseLayer,
          stripe,
          user: createUser({
            id: 'organizer-1',
            permissions: [...managerPermissions, 'events:cancelRegistrations'],
          }),
        }),
      ),
    );

  it.effect(
    'rejects a paid organizer choice under lock before removal even with cancellation access',
    () =>
      Effect.gen(function* () {
        const {
          databaseLayer,
          refundAllocations,
          refundClaims,
          transactionCommands,
          writes,
        } = createPaidCancellationDatabase({
          mode: 'registration',
          organizerAction: 'remove',
        });
        const stripe = createStripeClientDouble();

        const error = yield* removeWithCancellationAccess(
          databaseLayer,
          stripe,
        ).pipe(Effect.flip);

        expect(error).toMatchObject({
          _tag: 'EventRegistrationConflictError',
          message: expect.stringContaining('Cancel ticket'),
        });
        expect(transactionCommands).toEqual(['BEGIN', 'ROLLBACK']);
        expect(writes).toEqual([]);
        expect(refundClaims).toEqual([]);
        expect(refundAllocations).toEqual([]);
        expect(stripe.refunds.create).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    'keeps Cancel ticket and its refund and ticket notice for the manager’s own paid organizer choice',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, refundClaims, writes } =
          createPaidCancellationDatabase({
            mode: 'registration',
            organizerAction: 'cancel',
          });

        yield* eventRegistrationHandlers['events.cancelEventRegistration'](
          {
            eventId: 'event-1',
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            expectedUserId: 'attendee-1',
            registrationId: 'registration-1',
          },
          handlerOptions('events.cancelEventRegistration'),
        ).pipe(
          Effect.provide(
            createSqlContextLayer({
              databaseLayer,
              user: createUser({
                id: 'attendee-1',
                permissions: [
                  ...managerPermissions,
                  'events:cancelRegistrations',
                ],
              }),
            }),
          ),
        );

        expect(refundClaims).toHaveLength(1);
        expect(refundClaims[0]?.parameters[2]).toBe(-2500);
        const notices = writes.filter(({ statement }) =>
          statement.startsWith(`insert into "${getTableName(emailOutbox)}"`),
        );
        expect(notices).toHaveLength(1);
        expect(notices[0]?.parameters.slice(7)).toEqual([
          'Ticket cancelled: City tour',
          expect.stringContaining('A refund to your original payment method'),
          'attendee.contact@example.com',
        ]);
      }),
  );

  it.effect(
    'removes an organizer with a paid add-on and queues the refund and team notice together',
    () =>
      Effect.gen(function* () {
        const {
          databaseLayer,
          refundAllocations,
          refundClaims,
          transactionCommands,
          writes,
        } = createPaidCancellationDatabase({
          mode: 'addon',
          organizerAction: 'remove',
        });

        yield* removeWithCancellationAccess(
          databaseLayer,
          createStripeClientDouble(),
        );

        // One of four units was already used. Refund only the three remaining units.
        expect(refundClaims).toHaveLength(1);
        expect(refundClaims[0]?.parameters).toEqual([
          expect.any(String),
          tenant.id,
          -750,
          'Ticket refund',
          'EUR',
          'event-1',
          'registration-1',
          'organizer-1',
          false,
          'stripe',
          'registration-cancellation:registration-1:addon-transaction-1',
          'addon-transaction-1',
          'pending',
          'acct_persisted',
          true,
          expect.any(String),
          'attendee-1',
          'refund',
        ]);
        expect(refundAllocations).toHaveLength(1);
        expect(refundAllocations[0]?.parameters).toContain(
          refundClaims[0]?.parameters[0],
        );
        const notices = writes.filter(({ statement }) =>
          statement.startsWith(`insert into "${getTableName(emailOutbox)}"`),
        );
        expect(notices).toHaveLength(1);
        expect(notices[0]?.parameters.slice(7)).toEqual([
          'Removed from the organizer team: City tour',
          expect.stringContaining('A refund to your original payment method'),
          'current.organizer@example.com',
        ]);
        expect(notices[0]?.parameters[8]).toContain(
          'You were removed from the organizer team for City tour.',
        );
        expect(transactionCommands).toEqual([
          'BEGIN',
          'COMMIT',
          'BEGIN',
          'COMMIT',
        ]);
      }),
  );

  it.effect('refuses anonymous callers when removing an organizer', () =>
    Effect.gen(function* () {
      const error = yield* removeOrganizer({
        authenticated: false,
        permissions: [],
      });
      expect(error['_tag']).toBe('RpcUnauthorizedError');
    }),
  );

  it.effect(
    'refuses members without events:organizeAll before reading anything',
    () =>
      Effect.gen(function* () {
        const error = yield* removeOrganizer({
          permissions: ['events:cancelRegistrations'],
        });
        expect(error['_tag']).toBe('RpcForbiddenError');
        expect(error).toMatchObject({ permission: 'events:organizeAll' });
      }),
  );

  it.effect('does not find a sign-up of another person, event or tenant', () =>
    Effect.gen(function* () {
      const error = yield* removeOrganizer({
        permissions: managerPermissions,
        registrationRows: [],
      });
      expect(error['_tag']).toBe('EventRegistrationNotFoundError');
    }),
  );

  it.effect('only removes confirmed organizer sign-ups', () =>
    Effect.gen(function* () {
      for (const row of [
        registrationRow({ organizing: false }),
        registrationRow({ status: 'CANCELLED' }),
        registrationRow({ status: 'PENDING' }),
      ]) {
        const error = yield* removeOrganizer({
          permissions: managerPermissions,
          registrationRows: [row],
        });
        expect(error['_tag']).toBe('EventRegistrationConflictError');
      }
    }),
  );
});
