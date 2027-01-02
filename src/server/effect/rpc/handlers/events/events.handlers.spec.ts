import type * as SqlConnection from 'effect/sql/SqlConnection';

import { describe, expect, it, vi } from '@effect/vitest';
import * as EventsRpcs from '@shared/rpc-contracts/app-rpcs/events.rpcs';
import {
  createDefaultTenantDiscountProviders,
  DEFAULT_TENANT_RECEIPT_ALLOW_OTHER,
  DEFAULT_TENANT_RECEIPT_COUNTRIES,
} from '@shared/tenant-config';
import { Effect, Layer, Result } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';

import {
  eventInstances,
  eventRegistrationOptions,
  tenantStripeTaxRates,
  userDiscountCards,
} from '../../../../../db/schema';
import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { createRegistrationDatabaseTestLayer } from '../../../../testing/registration-database';
import { RpcAccess } from '../shared/rpc-access.service';
import { eventQueryHandlers } from './events-query.handlers';
import { eventHandlers } from './events.handlers';

const createRpcOptions = <R extends Rpc.Any>(rpc: R) => ({
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  requestId: RpcMessage.RequestId(1),
  rpc,
});

const tenant = {
  cancellationDeadlineHoursBeforeStart: 120,
  currency: 'EUR' as const,
  defaultLocation: undefined,
  discountProviders: createDefaultTenantDiscountProviders(),
  domain: 'tenant.example.com',
  id: 'tenant-1',
  maxActiveRegistrationsPerUser: 0,
  name: 'Tenant',
  receiptSettings: {
    allowOther: DEFAULT_TENANT_RECEIPT_ALLOW_OTHER,
    receiptCountries: [...DEFAULT_TENANT_RECEIPT_COUNTRIES],
  },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto' as const,
  timezone: 'Europe/Amsterdam',
  transferDeadlineHoursBeforeStart: 0,
};

const createUser = (permissions: readonly Permission[] = []) => ({
  auth0Id: 'auth0|user-1',
  communicationEmail: 'member@example.com',
  email: 'member@example.com',
  firstName: 'Tenant',
  homeTenantId: undefined,
  homeTenantName: undefined,
  iban: undefined,
  id: 'user-1',
  lastName: 'Member',
  paypalEmail: undefined,
  permissions,
  roleIds: [],
});

interface EventSqlQuery {
  readonly parameters: Parameters<SqlConnection.Connection['executeValues']>[1];
  readonly statement: string;
}

type RegistrationOptionAggregate = Pick<
  typeof eventRegistrationOptions.$inferSelect,
  'checkedInSpots' | 'confirmedSpots' | 'spots'
>;

const organizerAccessSql =
  'select "event_registrations"."id" from "event_registrations" inner join "event_registration_options" on "event_registrations"."registrationOptionId" = "event_registration_options"."id" where (("event_registrations"."tenantId" = $1) and ("event_registrations"."eventId" = $2) and ("event_registrations"."userId" = $3) and ("event_registrations"."status" = $4) and ("event_registration_options"."organizingRegistration" = $5)) limit $6';
const optionAggregateSql =
  'select "event_registration_options"."checkedInSpots", "event_registration_options"."confirmedSpots", "event_registration_options"."spots" from "event_registration_options" inner join "event_instances" on (("event_instances"."id" = "event_registration_options"."eventId") and ("event_instances"."tenantId" = $1)) where "event_registration_options"."eventId" = $2';
const attendeeProjectionSql =
  'select "d0"."applied_discounted_price" as "appliedDiscountedPrice", "d0"."applied_discount_type" as "appliedDiscountType", "d0"."base_price_at_registration" as "basePriceAtRegistration", "d0"."checked_in_guest_count" as "checkedInGuestCount", "d0"."checkInTime" as "checkInTime", "d0"."discount_amount" as "discountAmount", "d0"."guest_count" as "guestCount", "d0"."id" as "id", "d0"."registrationOptionId" as "registrationOptionId", "d0"."status" as "status", "addonPurchases"."r" as "addonPurchases", "registrationOption"."r" as "registrationOption", "transactions"."r" as "transactions", "user"."r" as "user" from "event_registrations" as "d0" ';

interface AssignableOrganizerOptionRow {
  readonly confirmedSpots: number;
  readonly id: string;
  readonly reservedSpots: number;
  readonly spots: number;
  readonly title: string;
}

const createEventQueryDatabase = ({
  assignableOptions = [],
  attendeeRows = [],
  eventEnd = new Date('2099-01-02T00:00:00.000Z'),
  eventStatus = 'APPROVED',
  organizerRegistration = false,
  registrationOptionAggregates = [],
}: {
  assignableOptions?: readonly AssignableOrganizerOptionRow[];
  attendeeRows?: readonly (readonly unknown[])[];
  eventEnd?: Date;
  eventStatus?: typeof eventInstances.$inferSelect.status;
  organizerRegistration?: boolean;
  registrationOptionAggregates?: readonly RegistrationOptionAggregate[];
} = {}) => {
  const attendeeQuery = vi.fn<(query: EventSqlQuery) => void>();
  const aggregateQuery = vi.fn<(query: EventSqlQuery) => void>();
  const organizerLookup = vi.fn<(query: EventSqlQuery) => void>();
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        if (statement === organizerAccessSql) {
          expect(parameters).toEqual([
            tenant.id,
            'event-1',
            'user-1',
            'CONFIRMED',
            true,
            1,
          ]);
          organizerLookup({ parameters, statement });
          return organizerRegistration ? [['registration-1']] : [];
        }
        if (
          statement.startsWith('select "end", "status" from "event_instances"')
        ) {
          expect(parameters).toEqual(['event-1', tenant.id]);
          return [[eventEnd, eventStatus]];
        }
        if (
          statement.includes('"isPaid" = $') &&
          statement.includes('"organizingRegistration" = $')
        ) {
          expect(parameters).toEqual([tenant.id, 'event-1', true, false]);
          return assignableOptions.map((option) => [
            option.confirmedSpots,
            option.id,
            option.reservedSpots,
            option.spots,
            option.title,
          ]);
        }
        if (statement === optionAggregateSql) {
          expect(parameters).toEqual([tenant.id, 'event-1']);
          aggregateQuery({ parameters, statement });
          return registrationOptionAggregates.map((option) => [
            option.checkedInSpots,
            option.confirmedSpots,
            option.spots,
          ]);
        }
        if (statement.startsWith(attendeeProjectionSql)) {
          expect(statement).toContain(
            'select "d1"."amount" as "amount", "d1"."status" as "status", "d1"."stripeCheckoutSessionId" as "stripeCheckoutSessionId", "d1"."type" as "type" from "transactions" as "d1" where (((("d1"."tenantId" = $3) and ("d1"."type" in ($4, $5)))) and ("d0"."id" = "d1"."eventRegistrationId"))',
          );
          expect(
            statement.endsWith(
              ' where (("d0"."eventId" = $7) and (not ("d0"."status" = $8)) and ("d0"."tenantId" = $9))',
            ),
          ).toBe(true);
          expect(parameters).toEqual([
            1,
            1,
            tenant.id,
            'registration',
            'addon',
            1,
            'event-1',
            'CANCELLED',
            tenant.id,
          ]);
          attendeeQuery({ parameters, statement });
          return attendeeRows.map((row) => [...row]);
        }
        throw new Error(`Unexpected organizer overview SQL: ${statement}`);
      }),
  });

  return { aggregateQuery, attendeeQuery, databaseLayer, organizerLookup };
};

const eventDetailSql = [
  'select "d0"."announcementRoleIds" as "announcementRoleIds", "d0"."creatorId" as "creatorId", "d0"."description" as "description", "d0"."end" as "end", "d0"."icon" as "icon", "d0"."id" as "id", "d0"."location" as "location", "d0"."start" as "start", "d0"."status" as "status", "d0"."statusComment" as "statusComment", "d0"."title" as "title", "registrationOptions"."r" as "registrationOptions", "reviewer"."r" as "reviewer" from "event_instances" as "d0"',
  `left join lateral(select coalesce(json_agg(row_to_json("t".*)), '[]') as "r" from (select "d1"."closeRegistrationTime" as "closeRegistrationTime", "d1"."confirmedSpots" as "confirmedSpots", "d1"."description" as "description", "d1"."eventId" as "eventId", "d1"."id" as "id", "d1"."isPaid" as "isPaid", "d1"."openRegistrationTime" as "openRegistrationTime", "d1"."organizingRegistration" as "organizingRegistration", "d1"."price" as "price", "d1"."registrationMode" as "registrationMode", "d1"."reservedSpots" as "reservedSpots", "d1"."roleIds" as "roleIds", "d1"."spots" as "spots", "d1"."stripeTaxRateId" as "stripeTaxRateId", "d1"."title" as "title" from "event_registration_options" as "d1" where "d0"."id" = "d1"."eventId") as "t") as "registrationOptions" on true`,
  'left join lateral(select row_to_json("t".*) "r" from (select "d1"."firstName" as "firstName", "d1"."lastName" as "lastName" from "users" as "d1" where "d0"."reviewedBy" = "d1"."id" limit $1) as "t") as "reviewer" on true',
  'where (("d0"."id" = $2) and ("d0"."tenantId" = $3)) limit $4',
].join(' ');
const eventAddonTypesSql =
  'select "d0"."id" as "id" from "event_addons" as "d0" where ((exists (select * from "event_instances" as "f0" where (("d0"."eventId" = "f0"."id") and ("f0"."tenantId" = $1)))) and ("d0"."eventId" = $2)) limit $3';
const eventAddonsSql =
  'select "event_addons"."allowMultiple", "event_addons"."allowPurchaseBeforeEvent", "event_addons"."allowPurchaseDuringEvent", "event_addons"."allowPurchaseDuringRegistration", "event_addons"."description", "event_addons"."id", "addon_to_event_registration_options"."included_quantity", "event_addons"."isPaid", "event_addons"."maxQuantityPerUser", "addon_to_event_registration_options"."optional_purchase_quantity", "event_addons"."price", "addon_to_event_registration_options"."registrationOptionId", "event_addons"."stripeTaxRateId", "event_addons"."title", "event_addons"."totalAvailableQuantity" from "event_addons" inner join "addon_to_event_registration_options" on "addon_to_event_registration_options"."addonId" = "event_addons"."id" where (("event_addons"."eventId" = $1) and ("addon_to_event_registration_options"."registrationOptionId" in ($2)))';
const eventQuestionsSql =
  'select "description", "id", "registrationOptionId", "required", "sortOrder", "title" from "event_registration_questions" where (("event_registration_questions"."eventId" = $1) and ("event_registration_questions"."registrationOptionId" in ($2))) order by "event_registration_questions"."sortOrder" asc, "event_registration_questions"."id" asc';
const optionDiscountsSql =
  'select "discountedPrice", "discountType", "registrationOptionId" from "event_registration_option_discounts" where (("event_registration_option_discounts"."discountType" = $1) and ("event_registration_option_discounts"."registrationOptionId" in ($2)))';
const discountCardsSql =
  'select "d0"."validFrom" as "validFrom", "d0"."validTo" as "validTo" from "user_discount_cards" as "d0" where (("d0"."status" = $1) and ("d0"."type" = $2) and ("d0"."userId" = $3))';

const optionTaxRatesSql =
  'select "displayName", "percentage", "stripeTaxRateId" from "tenant_stripe_tax_rates" where (("tenant_stripe_tax_rates"."tenantId" = $1) and ("tenant_stripe_tax_rates"."stripeAccountId" = $2) and ("tenant_stripe_tax_rates"."stripeTaxRateId" in ($3)))';

type TaxScenario =
  | 'free'
  | 'hiddenInvalid'
  | 'missingId'
  | 'missingRow'
  | 'mixedVisibleFreeHiddenInvalid'
  | 'nullDisplayName'
  | 'nullPercentage'
  | 'optionalAddonWithoutTax'
  | 'valid'
  | 'zeroPercentage';

const databaseTimestamp = (value: Date) =>
  value.toISOString().replace('T', ' ').replace('Z', '');

const createEventDiscountDatabase = ({
  addonCount = 0,
  cardUserId = 'other-user',
  hiddenOptions = false,
  mappingCount = 0,
  questionCount = 0,
  status = 'APPROVED',
  taxScenario = 'valid',
}: {
  addonCount?: number;
  cardUserId?: string;
  hiddenOptions?: boolean;
  mappingCount?: number;
  questionCount?: number;
  status?: typeof eventInstances.$inferSelect.status;
  taxScenario?: TaxScenario;
} = {}) => {
  const findAddons = vi.fn<(query: EventSqlQuery) => void>();
  const findCards = vi.fn<(query: EventSqlQuery) => void>();
  const readTaxRates = vi.fn<(query: EventSqlQuery) => void>();
  const selectDetails = vi.fn<(query: EventSqlQuery) => void>();
  const freeOption =
    taxScenario === 'free' ||
    taxScenario === 'mixedVisibleFreeHiddenInvalid' ||
    taxScenario === 'optionalAddonWithoutTax';
  const optionTaxRateId =
    freeOption || taxScenario === 'missingId' || taxScenario === 'hiddenInvalid'
      ? null
      : 'txr_option';
  const taxPercentage = taxScenario === 'zeroPercentage' ? '0' : '19';
  const taxRate = {
    displayName: taxScenario === 'nullDisplayName' ? null : 'VAT',
    percentage: taxScenario === 'nullPercentage' ? null : taxPercentage,
    stripeTaxRateId: 'txr_option',
  } satisfies Pick<
    typeof tenantStripeTaxRates.$inferSelect,
    'displayName' | 'percentage' | 'stripeTaxRateId'
  >;
  const optionIds = mappingCount > 20 ? ['option-1', 'option-2'] : ['option-1'];
  const optionFilterSql = `in (${optionIds.map((_, index) => `$${index + 2}`).join(', ')})`;
  const mappedAddonsSql = eventAddonsSql.replace(
    'in ($2)',
    () => optionFilterSql,
  );
  const questionsSql = eventQuestionsSql.replace(
    'in ($2)',
    () => optionFilterSql,
  );
  const discountsSql = optionDiscountsSql.replace(
    'in ($2)',
    () => optionFilterSql,
  );
  const option = {
    closeRegistrationTime: new Date('2099-01-01T00:00:00.000Z'),
    confirmedSpots: 0,
    description: null,
    eventId: 'event-1',
    id: 'option-1',
    isPaid: !freeOption,
    openRegistrationTime: new Date('2098-01-01T00:00:00.000Z'),
    organizingRegistration: false,
    price: freeOption ? 0 : 2000,
    registrationMode: 'fcfs',
    reservedSpots: 0,
    roleIds: [],
    spots: 20,
    stripeTaxRateId: optionTaxRateId,
    title: 'Participant',
  } satisfies Pick<
    typeof eventRegistrationOptions.$inferSelect,
    | 'closeRegistrationTime'
    | 'confirmedSpots'
    | 'description'
    | 'eventId'
    | 'id'
    | 'isPaid'
    | 'openRegistrationTime'
    | 'organizingRegistration'
    | 'price'
    | 'registrationMode'
    | 'reservedSpots'
    | 'roleIds'
    | 'spots'
    | 'stripeTaxRateId'
    | 'title'
  >;
  const registrationOptions = optionIds.map((id) => ({
    ...option,
    closeRegistrationTime: databaseTimestamp(option.closeRegistrationTime),
    id,
    openRegistrationTime: databaseTimestamp(option.openRegistrationTime),
    roleIds: hiddenOptions ? ['hidden-role'] : option.roleIds,
  }));
  if (taxScenario === 'mixedVisibleFreeHiddenInvalid') {
    registrationOptions.push({
      ...option,
      closeRegistrationTime: databaseTimestamp(option.closeRegistrationTime),
      id: 'hidden-option',
      isPaid: true,
      openRegistrationTime: databaseTimestamp(option.openRegistrationTime),
      price: 2000,
      roleIds: ['hidden-role'],
      stripeTaxRateId: null,
    });
  }
  const event = {
    announcementRoleIds: [],
    creatorId: 'organizer-1',
    description: 'Tenant-scoped event',
    end: new Date('2099-01-02T00:00:00.000Z'),
    icon: { iconColor: 0, iconName: 'calendar' },
    id: 'event-1',
    location: null,
    start: new Date('2099-01-01T12:00:00.000Z'),
    status,
    statusComment: null,
    title: 'Tenant-scoped event',
  } satisfies Pick<
    typeof eventInstances.$inferSelect,
    | 'announcementRoleIds'
    | 'creatorId'
    | 'description'
    | 'end'
    | 'icon'
    | 'id'
    | 'location'
    | 'start'
    | 'status'
    | 'statusComment'
    | 'title'
  >;
  const accountCards = [
    {
      status: 'verified',
      type: 'esnCard',
      userId: cardUserId,
      validFrom: new Date('2000-01-01T00:00:00.000Z'),
      validTo: new Date('2100-01-01T00:00:00.000Z'),
    },
  ] satisfies readonly Pick<
    typeof userDiscountCards.$inferSelect,
    'status' | 'type' | 'userId' | 'validFrom' | 'validTo'
  >[];
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        if (statement === eventDetailSql) {
          expect(parameters).toEqual([1, event.id, tenant.id, 1]);
          return [
            [
              event.announcementRoleIds,
              event.creatorId,
              event.description,
              event.end,
              event.icon,
              event.id,
              event.location,
              event.start,
              event.status,
              event.statusComment,
              event.title,
              registrationOptions,
              null,
            ],
          ];
        }
        if (statement === eventAddonTypesSql) {
          expect(parameters).toEqual([tenant.id, event.id, 21]);
          findAddons({ parameters, statement });
          return Array.from({ length: addonCount }, (_, index) => [
            `addon-${index}`,
          ]);
        }
        if (statement === mappedAddonsSql) {
          expect(parameters).toEqual([event.id, ...optionIds]);
          selectDetails({ parameters, statement });
          return Array.from({ length: mappingCount }, (_, index) => [
            true,
            false,
            false,
            true,
            null,
            `addon-${index % 20}`,
            taxScenario === 'optionalAddonWithoutTax' ? 0 : 1,
            taxScenario === 'optionalAddonWithoutTax',
            1,
            taxScenario === 'optionalAddonWithoutTax' ? 1 : 0,
            taxScenario === 'optionalAddonWithoutTax' ? 500 : 0,
            `option-${1 + Math.floor(index / 20)}`,
            null,
            'Included item',
            100,
          ]);
        }
        if (statement === questionsSql) {
          expect(parameters).toEqual([event.id, ...optionIds]);
          selectDetails({ parameters, statement });
          return Array.from({ length: questionCount }, (_, index) => [
            null,
            `question-${index}`,
            'option-1',
            true,
            index,
            `Question ${index}`,
          ]);
        }
        if (statement === discountsSql) {
          expect(parameters).toEqual(['esnCard', ...optionIds]);
          selectDetails({ parameters, statement });
          return optionIds.map((id) => [1000, 'esnCard', id]);
        }
        if (statement === optionTaxRatesSql) {
          expect(parameters).toEqual([tenant.id, 'acct_tenant', 'txr_option']);
          readTaxRates({ parameters, statement });
          return taxScenario === 'missingRow'
            ? []
            : [
                [
                  taxRate.displayName,
                  taxRate.percentage,
                  taxRate.stripeTaxRateId,
                ],
              ];
        }
        if (statement === discountCardsSql) {
          expect(parameters).toEqual(['verified', 'esnCard', 'user-1']);
          findCards({ parameters, statement });
          return accountCards
            .filter(
              (card) =>
                card.status === parameters[0] &&
                card.type === parameters[1] &&
                card.userId === parameters[2],
            )
            .map((card) => [card.validFrom, card.validTo]);
        }
        throw new Error(`Unexpected event discount SQL: ${statement}`);
      }),
  });

  return {
    databaseLayer,
    findAddons,
    findCards,
    freeOption,
    optionTaxRateId,
    readTaxRates,
    selectDetails,
    taxPercentage,
  };
};

const createContextLayer = ({
  authenticated = true,
  databaseLayer,
  tenantOverride = tenant,
  user = createUser(),
}: {
  authenticated?: boolean;
  databaseLayer: ReturnType<typeof createRegistrationDatabaseTestLayer>;
  tenantOverride?: RpcRequestContextShape['tenant'];
  user?: ReturnType<typeof createUser>;
}) => {
  const context = {
    authData: {},
    authenticated,
    permissions: user.permissions,
    tenant: tenantOverride,
    user,
    userAssigned: true,
  } satisfies RpcRequestContextShape;

  return Layer.mergeAll(
    RpcAccess.Default,
    Layer.succeed(RpcRequestContext, context),
    databaseLayer,
  );
};

describe('event discount tenant policy and global account ownership', () => {
  for (const enabled of [true, false]) {
    it.effect(
      `uses the global account card only when the organization program is ${enabled ? 'enabled' : 'disabled'}`,
      () =>
        Effect.gen(function* () {
          const fixture = createEventDiscountDatabase({ cardUserId: 'user-1' });
          const event = yield* eventQueryHandlers['events.findOne'](
            { id: 'event-1' },
            createRpcOptions(
              EventsRpcs.EventsFindOne.middleware(RpcRequestContextMiddleware),
            ),
          ).pipe(
            Effect.provide(
              createContextLayer({
                databaseLayer: fixture.databaseLayer,
                tenantOverride: {
                  ...tenant,
                  discountProviders: {
                    esnCard: {
                      config: {},
                      status: enabled ? 'enabled' : 'disabled',
                    },
                  },
                  stripeAccountId: 'acct_tenant',
                },
              }),
            ),
          );
          expect(event.registrationOptions[0]).toMatchObject({
            appliedDiscountType: enabled ? 'esnCard' : null,
            discountApplied: enabled,
            effectivePrice: enabled ? 1000 : 2000,
            esnCardDiscountedPrice: enabled ? 1000 : null,
          });
          if (enabled) {
            expect(fixture.findCards).toHaveBeenCalledExactlyOnceWith({
              parameters: ['verified', 'esnCard', 'user-1'],
              statement: discountCardsSql,
            });
          } else {
            expect(fixture.findCards).not.toHaveBeenCalled();
          }
        }),
    );
  }

  for (const {
    addonCount,
    hiddenOptions,
    mappingCount,
    questionCount,
    status,
    taxScenario,
  } of [
    {
      addonCount: 0,
      hiddenOptions: false,
      mappingCount: 0,
      questionCount: 0,
      status: 'APPROVED',
      taxScenario: 'valid',
    },
    {
      addonCount: 0,
      hiddenOptions: false,
      mappingCount: 0,
      questionCount: 25,
      status: 'APPROVED',
      taxScenario: 'valid',
    },
    {
      addonCount: 0,
      hiddenOptions: false,
      mappingCount: 0,
      questionCount: 26,
      status: 'APPROVED',
      taxScenario: 'valid',
    },
    {
      addonCount: 20,
      hiddenOptions: false,
      mappingCount: 40,
      questionCount: 0,
      status: 'APPROVED',
      taxScenario: 'valid',
    },
    {
      addonCount: 21,
      hiddenOptions: false,
      mappingCount: 0,
      questionCount: 0,
      status: 'APPROVED',
      taxScenario: 'valid',
    },
    {
      addonCount: 21,
      hiddenOptions: true,
      mappingCount: 0,
      questionCount: 0,
      status: 'APPROVED',
      taxScenario: 'valid',
    },
    {
      addonCount: 21,
      hiddenOptions: false,
      mappingCount: 0,
      questionCount: 0,
      status: 'DRAFT',
      taxScenario: 'valid',
    },
    ...(
      [
        'missingId',
        'missingRow',
        'nullPercentage',
        'zeroPercentage',
        'nullDisplayName',
        'free',
        'hiddenInvalid',
        'optionalAddonWithoutTax',
        'mixedVisibleFreeHiddenInvalid',
      ] as const
    ).map((taxScenario) => ({
      addonCount: taxScenario === 'optionalAddonWithoutTax' ? 1 : 0,
      hiddenOptions: taxScenario === 'hiddenInvalid',
      mappingCount: taxScenario === 'optionalAddonWithoutTax' ? 1 : 0,
      questionCount: 0,
      status: 'APPROVED' as const,
      taxScenario,
    })),
  ] satisfies readonly Parameters<typeof createEventDiscountDatabase>[0][]) {
    it.effect(
      `bounds visible events before registration: questions=${questionCount}, add-ons=${addonCount}, mappings=${mappingCount}, hidden=${hiddenOptions}, status=${status}, tax=${taxScenario}`,
      () =>
        Effect.gen(function* () {
          const {
            databaseLayer,
            findAddons,
            findCards,
            freeOption,
            optionTaxRateId,
            readTaxRates,
            selectDetails,
            taxPercentage,
          } = createEventDiscountDatabase({
            addonCount,
            hiddenOptions,
            mappingCount,
            questionCount,
            status,
            taxScenario,
          });

          const result = yield* eventQueryHandlers['events.findOne'](
            { id: 'event-1' },
            createRpcOptions(
              EventsRpcs.EventsFindOne.middleware(RpcRequestContextMiddleware),
            ),
          ).pipe(
            Effect.result,
            Effect.provide(
              createContextLayer({
                databaseLayer,
                tenantOverride: {
                  ...tenant,
                  discountProviders: {
                    esnCard: { config: {}, status: 'enabled' },
                  },
                  stripeAccountId: 'acct_tenant',
                },
              }),
            ),
          );

          if (status === 'DRAFT') {
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result))
              expect(result.failure).toMatchObject({
                _tag: 'EventNotFoundError',
              });
            expect(findAddons).not.toHaveBeenCalled();
            expect(selectDetails).not.toHaveBeenCalled();
            expect(findCards).not.toHaveBeenCalled();
            return;
          }
          expect(findAddons).toHaveBeenCalledExactlyOnceWith({
            parameters: [tenant.id, 'event-1', 21],
            statement: eventAddonTypesSql,
          });
          if (addonCount > 20) {
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result))
              expect(result.failure).toMatchObject({
                _tag: 'EventConflictError',
                message:
                  'Registration is unavailable because its add-on settings need to be corrected. Contact the organizer.',
              });
            expect(selectDetails).not.toHaveBeenCalled();
            expect(findCards).not.toHaveBeenCalled();
            return;
          }
          if (questionCount > 25) {
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result))
              expect(result.failure._tag).toBe('EventConflictError');
            expect(findCards).not.toHaveBeenCalled();
            return;
          }
          if (!hiddenOptions && optionTaxRateId) {
            expect(readTaxRates).toHaveBeenCalledExactlyOnceWith({
              parameters: [tenant.id, 'acct_tenant', 'txr_option'],
              statement: optionTaxRatesSql,
            });
          } else {
            expect(readTaxRates).not.toHaveBeenCalled();
          }
          if (
            ['missingId', 'missingRow', 'nullPercentage'].includes(taxScenario)
          ) {
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              expect(result.failure).toMatchObject({
                _tag: 'EventConflictError',
                message:
                  'Registration is unavailable because its tax settings need to be corrected. Contact the organizer.',
              });
            }
            expect(findCards).not.toHaveBeenCalled();
            return;
          }
          expect(Result.isSuccess(result)).toBe(true);
          if (Result.isFailure(result))
            throw new Error('Expected actionable event');
          const event = result.success;
          expect(findCards).toHaveBeenCalledWith({
            parameters: ['verified', 'esnCard', 'user-1'],
            statement: discountCardsSql,
          });
          if (hiddenOptions) {
            expect(event.registrationOptions).toEqual([]);
            expect(event.hasRegistrationOptions).toBe(true);
            expect(event.registrationOptionsHiddenByEligibility).toBe(true);
            expect(selectDetails).not.toHaveBeenCalled();
            return;
          }
          if (taxScenario === 'mixedVisibleFreeHiddenInvalid') {
            expect(
              event.registrationOptions.map((option) => option.id),
            ).toEqual(['option-1']);
            expect(event.hasRegistrationOptions).toBe(true);
            expect(event.registrationOptionsHiddenByEligibility).toBe(false);
          }
          expect(event.addOns).toHaveLength(Math.min(mappingCount, 20));
          if (mappingCount === 40) {
            expect(event.registrationOptions).toHaveLength(2);
            for (const addOn of event.addOns) {
              expect(addOn.registrationOptions).toEqual([
                {
                  includedQuantity: 1,
                  optionalPurchaseQuantity: 0,
                  registrationOptionId: 'option-1',
                },
                {
                  includedQuantity: 1,
                  optionalPurchaseQuantity: 0,
                  registrationOptionId: 'option-2',
                },
              ]);
            }
          }
          expect(event.registrationOptions[0].questions).toHaveLength(
            questionCount,
          );
          expect(event.registrationOptions[0]).toMatchObject({
            appliedDiscountType: null,
            discountApplied: false,
            effectivePrice: freeOption ? 0 : 2000,
            esnCardDiscountedPrice: null,
            isPaid: !freeOption,
            taxRateDisplayName:
              freeOption || taxScenario === 'nullDisplayName' ? null : 'VAT',
            taxRatePercentage: freeOption ? null : taxPercentage,
          });
          if (taxScenario === 'optionalAddonWithoutTax') {
            expect(event.addOns[0]).toMatchObject({
              isPaid: true,
              price: 500,
              registrationOptions: [
                {
                  includedQuantity: 0,
                  optionalPurchaseQuantity: 1,
                  registrationOptionId: 'option-1',
                },
              ],
              stripeTaxRateId: null,
              taxRatePercentage: null,
            });
          }
          expect(event.registrationOptions[0]).not.toHaveProperty(
            'checkedInSpots',
          );
          expect(event.registrationOptions[0]).not.toHaveProperty(
            'registeredDescription',
          );
          expect(event.registrationOptions[0]).not.toHaveProperty('roleIds');
          expect(event.registrationOptions[0]).not.toHaveProperty(
            'stripeTaxRateId',
          );
        }),
    );
  }
});

describe('eventHandlers composition', () => {
  it('contains the full events rpc handler set', () => {
    expect(Object.keys(eventHandlers).toSorted()).toEqual([
      'events.addOrganizer',
      'events.approveRegistration',
      'events.canOrganize',
      'events.cancelEventRegistration',
      'events.cancelRegistration',
      'events.cancelRegistrationAddon',
      'events.checkInRegistration',
      'events.create',
      'events.eventList',
      'events.findGraphForEdit',
      'events.findOne',
      'events.findOrganizerCandidates',
      'events.getOrganizeOverview',
      'events.getPendingReviews',
      'events.getRegistrationStatus',
      'events.joinWaitlist',
      'events.purchaseRegistrationAddon',
      'events.redeemRegistrationAddon',
      'events.registerForEvent',
      'events.registrationScanned',
      'events.removeOrganizer',
      'events.reviewEvent',
      'events.scanTicket',
      'events.submitForReview',
      'events.undoRegistrationAddonRedemption',
      'events.updateAnnouncementDiscovery',
      'events.updateGraph',
    ]);
  });
});

describe('organizer overview authorization', () => {
  it.effect('denies a non-organizer before querying attendee data', () =>
    Effect.gen(function* () {
      const { attendeeQuery, databaseLayer } = createEventQueryDatabase();

      const error = yield* eventQueryHandlers['events.getOrganizeOverview'](
        { eventId: 'event-1' },
        createRpcOptions(
          EventsRpcs.EventsGetOrganizeOverview.middleware(
            RpcRequestContextMiddleware,
          ),
        ),
      ).pipe(
        Effect.flip,
        Effect.provide(createContextLayer({ databaseLayer })),
      );

      expect(error._tag).toBe('RpcForbiddenError');
      expect(error).toMatchObject({ permission: 'events:organizeAll' });
      expect(attendeeQuery).not.toHaveBeenCalled();
    }),
  );

  it.effect('uses confirmed organizer registration access in both RPCs', () =>
    Effect.gen(function* () {
      const { attendeeQuery, databaseLayer } = createEventQueryDatabase({
        organizerRegistration: true,
      });
      const layer = createContextLayer({ databaseLayer });

      const canOrganize = yield* eventQueryHandlers['events.canOrganize'](
        { eventId: 'event-1' },
        createRpcOptions(
          EventsRpcs.EventsCanOrganize.middleware(RpcRequestContextMiddleware),
        ),
      ).pipe(Effect.provide(layer));
      const overview = yield* eventQueryHandlers['events.getOrganizeOverview'](
        { eventId: 'event-1' },
        createRpcOptions(
          EventsRpcs.EventsGetOrganizeOverview.middleware(
            RpcRequestContextMiddleware,
          ),
        ),
      ).pipe(Effect.provide(layer));

      expect(canOrganize).toBe(true);
      expect(overview).toEqual({
        organizerAssignment: null,
        registrationOptions: [],
        stats: { capacity: 0, checkedIn: 0, registered: 0 },
      });
      expect(attendeeQuery).toHaveBeenCalledOnce();
    }),
  );

  it.effect.each([
    {
      organizerAssignment: null,
      permission: 'events:organizeAll' as const,
    },
    {
      organizerAssignment: null,
      permission: 'finance:manageReceipts' as const,
    },
  ])(
    'allows overview access but not team modification through $permission alone',
    ({ organizerAssignment, permission }) =>
      Effect.gen(function* () {
        const { attendeeQuery, databaseLayer, organizerLookup } =
          createEventQueryDatabase();

        const overview = yield* eventQueryHandlers[
          'events.getOrganizeOverview'
        ](
          { eventId: 'event-1' },
          createRpcOptions(
            EventsRpcs.EventsGetOrganizeOverview.middleware(
              RpcRequestContextMiddleware,
            ),
          ),
        ).pipe(
          Effect.provide(
            createContextLayer({
              databaseLayer,
              user: createUser([permission]),
            }),
          ),
        );

        expect(overview).toEqual({
          organizerAssignment,
          registrationOptions: [],
          stats: { capacity: 0, checkedIn: 0, registered: 0 },
        });
        expect(organizerLookup).not.toHaveBeenCalled();
        expect(attendeeQuery).toHaveBeenCalledOnce();
      }),
  );

  it.effect(
    'derives stats from every tenant-scoped option, including role-hidden options without registrations',
    () =>
      Effect.gen(function* () {
        const { aggregateQuery, databaseLayer } = createEventQueryDatabase({
          registrationOptionAggregates: [
            { checkedInSpots: 1, confirmedSpots: 2, spots: 4 },
            { checkedInSpots: 0, confirmedSpots: 1, spots: 2 },
          ],
        });

        const overview = yield* eventQueryHandlers[
          'events.getOrganizeOverview'
        ](
          { eventId: 'event-1' },
          createRpcOptions(
            EventsRpcs.EventsGetOrganizeOverview.middleware(
              RpcRequestContextMiddleware,
            ),
          ),
        ).pipe(
          Effect.provide(
            createContextLayer({
              databaseLayer,
              user: createUser(['events:organizeAll']),
            }),
          ),
        );

        expect(overview).toEqual({
          organizerAssignment: null,
          registrationOptions: [],
          stats: { capacity: 6, checkedIn: 1, registered: 3 },
        });
        expect(aggregateQuery).toHaveBeenCalledWith({
          parameters: [tenant.id, 'event-1'],
          statement: optionAggregateSql,
        });
        expect(aggregateQuery).toHaveBeenCalledOnce();
      }),
  );

  it.effect.each([
    {
      expected: true,
      permissions: ['events:organizeAll', 'events:checkInManually'] as const,
    },
    { expected: false, permissions: ['events:organizeAll'] as const },
  ])(
    'returns per-option manual check-in access and remaining guests ($permissions)',
    ({ expected, permissions }) =>
      Effect.gen(function* () {
        const { databaseLayer } = createEventQueryDatabase({
          attendeeRows: [
            [
              null,
              null,
              0,
              1,
              new Date('2026-09-15T12:00:00.000Z'),
              0,
              3,
              'registration-1',
              'option-1',
              'CONFIRMED',
              [],
              {
                id: 'option-1',
                organizingRegistration: false,
                price: 0,
                registrationMode: 'fcfs',
                title: 'Participant',
              },
              [],
              {
                email: 'alice@example.com',
                firstName: 'Alice',
                id: 'attendee-1',
                lastName: 'Doe',
              },
            ],
          ],
        });

        const overview = yield* eventQueryHandlers[
          'events.getOrganizeOverview'
        ](
          { eventId: 'event-1' },
          createRpcOptions(
            EventsRpcs.EventsGetOrganizeOverview.middleware(
              RpcRequestContextMiddleware,
            ),
          ),
        ).pipe(
          Effect.provide(
            createContextLayer({
              databaseLayer,
              user: createUser(permissions),
            }),
          ),
        );

        const [option] = overview.registrationOptions;
        expect(option?.canCheckInManually).toBe(expected);
        expect(option?.users).toHaveLength(1);
        expect(option?.users[0]?.remainingGuestCount).toBe(2);
      }),
  );
});

describe('organizer assignment in the overview', () => {
  const managerPermissions = [
    'events:organizeAll',
    'users:viewAll',
    'organizers:modify',
  ] as const;
  const runOverview = (
    fixture: ReturnType<typeof createEventQueryDatabase>,
    permissions: readonly Permission[],
  ) =>
    eventQueryHandlers['events.getOrganizeOverview'](
      { eventId: 'event-1' },
      createRpcOptions(
        EventsRpcs.EventsGetOrganizeOverview.middleware(
          RpcRequestContextMiddleware,
        ),
      ),
    ).pipe(
      Effect.provide(
        createContextLayer({
          databaseLayer: fixture.databaseLayer,
          user: createUser(permissions),
        }),
      ),
    );

  it.effect.each([
    { free: true, paid: false, permissions: managerPermissions },
    {
      free: true,
      paid: true,
      permissions: [
        ...managerPermissions,
        'events:cancelRegistrations',
      ] as const,
    },
    {
      free: false,
      paid: false,
      permissions: [
        'events:organizeAll',
        'events:cancelRegistrations',
      ] as const,
    },
    { free: false, paid: false, permissions: ['events:organizeAll'] as const },
  ])(
    'checks organizer removal per registration with $permissions',
    ({ free, paid, permissions }) =>
      Effect.gen(function* () {
        const addon = {
          amount: 750,
          status: 'successful',
          stripeCheckoutSessionId: null,
          type: 'addon',
        };
        const registration = { ...addon, type: 'registration' };
        const row = (
          id: string,
          transactions: (typeof addon)[],
          status = 'CONFIRMED',
        ) => [
          null,
          null,
          0,
          0,
          null,
          0,
          0,
          id,
          'helper',
          status,
          [],
          {
            id: 'helper',
            isPaid: false,
            organizingRegistration: true,
            price: 0,
            registrationMode: 'application',
            title: 'Helper',
          },
          transactions,
          {
            communicationEmail: 'helper@example.com',
            firstName: id,
            id,
            lastName: 'Helper',
          },
        ];
        const fixture = createEventQueryDatabase({
          attendeeRows: [
            row('freeChoice', []),
            row('paidAddon', [addon]),
            row('cancelledAddon', [
              { ...addon, status: 'cancelled' },
              { ...registration, amount: 0 },
            ]),
            row('paidRegistration', [registration]),
            row('zeroAddon', [
              { ...addon, amount: 0 },
              { ...registration, status: 'cancelled' },
            ]),
            row('pendingAddon', [{ ...addon, status: 'pending' }]),
            row(
              'addonApplication',
              [{ ...addon, status: 'pending' }],
              'PENDING',
            ),
            row(
              'registrationApplication',
              [{ ...registration, status: 'pending' }],
              'PENDING',
            ),
          ],
        });
        const overview = yield* runOverview(fixture, permissions);
        expect(fixture.attendeeQuery).toHaveBeenCalledOnce();
        const users = overview.registrationOptions[0].users;
        const byId = Object.fromEntries(
          users.map((user) => [user.registrationId, user]),
        );
        expect(byId).toMatchObject({
          addonApplication: { canRemoveOrganizer: false },
          cancelledAddon: { canRemoveOrganizer: free },
          freeChoice: { canRemoveOrganizer: free },
          paidAddon: { canRemoveOrganizer: paid },
          paidRegistration: { canRemoveOrganizer: paid },
          pendingAddon: { canRemoveOrganizer: paid },
          registrationApplication: { canRemoveOrganizer: false },
          zeroAddon: { canRemoveOrganizer: free },
        });
        expect(byId.paidAddon).not.toHaveProperty('transactions');
        expect(byId.addonApplication).toMatchObject({
          manualApprovalAvailable: true,
          paymentPending: false,
          paymentSetupRequired: false,
        });
        expect(byId.registrationApplication).toMatchObject({
          manualApprovalAvailable: false,
          paymentPending: true,
          paymentSetupRequired: true,
        });
      }),
  );

  it.effect(
    'lists assignable organizer choices by title with the places that are left',
    () =>
      Effect.gen(function* () {
        const fixture = createEventQueryDatabase({
          assignableOptions: [
            {
              confirmedSpots: 2,
              id: 'option-b',
              reservedSpots: 0,
              spots: 5,
              title: 'Stage crew',
            },
            {
              confirmedSpots: 3,
              id: 'option-a',
              reservedSpots: 2,
              spots: 4,
              title: 'Bar team',
            },
          ],
        });

        const overview = yield* runOverview(fixture, managerPermissions);

        expect(overview.organizerAssignment).toEqual({
          issue: null,
          options: [
            {
              availableSpots: 0,
              registrationOptionId: 'option-a',
              title: 'Bar team',
            },
            {
              availableSpots: 3,
              registrationOptionId: 'option-b',
              title: 'Stage crew',
            },
          ],
        });
      }),
  );

  it.effect.each([
    {
      eventEnd: new Date('2099-01-02T00:00:00.000Z'),
      eventStatus: 'DRAFT' as const,
      issue: 'eventNotPublished',
    },
    {
      eventEnd: new Date('2000-01-02T00:00:00.000Z'),
      eventStatus: 'APPROVED' as const,
      issue: 'eventEnded',
    },
    {
      eventEnd: new Date('2099-01-02T00:00:00.000Z'),
      eventStatus: 'APPROVED' as const,
      issue: 'noAssignableOrganizerOption',
    },
  ])('explains $issue', ({ eventEnd, eventStatus, issue }) =>
    Effect.gen(function* () {
      const fixture = createEventQueryDatabase({ eventEnd, eventStatus });

      const overview = yield* runOverview(fixture, managerPermissions);

      expect(overview.organizerAssignment?.issue).toBe(issue);
    }),
  );

  it.effect(
    'shows no organizer management to a confirmed organizer without management grants',
    () =>
      Effect.gen(function* () {
        const fixture = createEventQueryDatabase({
          organizerRegistration: true,
        });

        const overview = yield* runOverview(fixture, []);

        expect(overview.organizerAssignment).toBeNull();
      }),
  );
});

describe('organizer candidate search authorization', () => {
  const search = (
    fixture: ReturnType<typeof createEventQueryDatabase>,
    context: { authenticated?: boolean; permissions: readonly Permission[] },
  ) =>
    eventQueryHandlers['events.findOrganizerCandidates'](
      {
        eventId: 'event-1',
        registrationOptionId: 'option-1',
        search: 'Alice',
      },
      createRpcOptions(
        EventsRpcs.EventsFindOrganizerCandidates.middleware(
          RpcRequestContextMiddleware,
        ),
      ),
    ).pipe(
      Effect.provide(
        createContextLayer({
          authenticated: context.authenticated ?? true,
          databaseLayer: fixture.databaseLayer,
          user: createUser(context.permissions),
        }),
      ),
      Effect.flip,
    );

  it.effect('refuses anonymous callers before querying', () =>
    Effect.gen(function* () {
      const error = yield* search(createEventQueryDatabase(), {
        authenticated: false,
        permissions: [],
      });

      expect(error._tag).toBe('RpcUnauthorizedError');
    }),
  );

  it.effect(
    'refuses members and confirmed organizers without events:organizeAll before querying',
    () =>
      Effect.gen(function* () {
        const fixture = createEventQueryDatabase({
          organizerRegistration: true,
        });

        const error = yield* search(fixture, { permissions: [] });

        expect(error._tag).toBe('RpcForbiddenError');
        expect(error).toMatchObject({ permission: 'events:organizeAll' });
        expect(fixture.organizerLookup).not.toHaveBeenCalled();
      }),
  );
});
