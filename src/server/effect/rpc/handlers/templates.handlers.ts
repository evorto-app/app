import { RpcBadRequestError } from '@shared/errors/rpc-errors';
import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';

import type { AppRpcHandlers } from './shared/handler-types';

import { Database, type DatabaseClient } from '../../../../db';
import {
  eventInstances,
  eventTemplates,
  templateEventAddons,
  templateRegistrationOptions,
} from '../../../../db/schema';
import { ensureStripeForPaidEventConfiguration } from '../../../payments/paid-event-configuration';
import { lockTenantRoleGraph } from '../../../roles/tenant-role-graph';
import { lockTenantCurrencyForFinancialConfiguration } from '../../../tenant-currency-integrity';
import { RpcAccess } from './shared/rpc-access.service';
import {
  loadTemplateGraphDetail,
  templateGraphNotFoundError,
} from './templates/template-graph.query';
import { TemplateGraphService } from './templates/template-graph.service';

const databaseEffect = <A>(
  operation: (database: DatabaseClient) => Effect.Effect<A, unknown, never>,
): Effect.Effect<A, never, Database> =>
  Database.use((database) => operation(database).pipe(Effect.orDie));

export const templateHandlers = {
  'templates.create': (input, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:create');
      const { tenant } = yield* RpcAccess.current();

      return yield* Database.use((database) =>
        database
          .transaction((transaction) => {
            const transactionalDatabase = Object.assign(transaction, {
              $client: database.$client,
            });
            return Effect.gen(function* () {
              yield* ensureStripeForPaidEventConfiguration(
                transaction,
                tenant.id,
                {
                  addOns: input.addOns,
                  registrationOptions: input.registrationOptions,
                },
              );
              yield* lockTenantRoleGraph(transaction, tenant.id);
              yield* lockTenantCurrencyForFinancialConfiguration(
                transaction,
                tenant.id,
                tenant.currency,
              );
              const created = yield* TemplateGraphService.createTemplate({
                esnCardEnabled:
                  tenant.discountProviders?.esnCard?.status === 'enabled',
                input,
                tenantId: tenant.id,
              }).pipe(Effect.provideService(Database, transactionalDatabase));

              return yield* loadTemplateGraphDetail(
                transaction,
                tenant.id,
                created.id,
              );
            });
          })
          .pipe(
            Effect.catch((error) =>
              error instanceof RpcBadRequestError
                ? Effect.fail(error)
                : Effect.die(error),
            ),
          ),
      );
    }),
  'templates.delete': ({ id }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:delete');
      const { platformAuthority, tenant, user } = yield* RpcAccess.current();

      yield* Database.use((database) =>
        database
          .transaction((transaction) =>
            Effect.gen(function* () {
              // Event creation reads its template with a share lock, so this
              // update lock serializes with it: either the new event commits
              // before we look for events and blocks the deletion, or event
              // creation waits and then reports the template as unavailable.
              const lockedTemplates = yield* transaction
                .select({ id: eventTemplates.id })
                .from(eventTemplates)
                .where(
                  and(
                    eq(eventTemplates.id, id),
                    eq(eventTemplates.tenantId, tenant.id),
                  ),
                )
                .for('update');
              if (lockedTemplates.length === 0) {
                return yield* Effect.fail(templateGraphNotFoundError());
              }

              const events = yield* transaction
                .select({ id: eventInstances.id })
                .from(eventInstances)
                .where(
                  and(
                    eq(eventInstances.templateId, id),
                    eq(eventInstances.tenantId, tenant.id),
                  ),
                )
                .limit(1);
              if (events.length > 0) {
                return yield* Effect.fail(
                  new RpcBadRequestError({
                    message:
                      "This template can't be deleted because events were created from it.",
                    reason: 'templateInUse',
                  }),
                );
              }

              // The option foreign key to the template does not cascade.
              // Deleting options removes their discounts, questions and
              // add-on mappings; add-ons cascade from the template itself.
              yield* transaction
                .delete(templateRegistrationOptions)
                .where(eq(templateRegistrationOptions.templateId, id));
              yield* transaction
                .delete(templateEventAddons)
                .where(eq(templateEventAddons.templateId, id));
              const deletedTemplates = yield* transaction
                .delete(eventTemplates)
                .where(
                  and(
                    eq(eventTemplates.id, id),
                    eq(eventTemplates.tenantId, tenant.id),
                  ),
                )
                .returning({ id: eventTemplates.id });
              if (deletedTemplates.length === 0) {
                return yield* Effect.die(
                  new Error(
                    `Locked template ${id} was not deleted for tenant ${tenant.id}`,
                  ),
                );
              }
            }),
          )
          .pipe(
            Effect.catch((error) =>
              error instanceof RpcBadRequestError
                ? Effect.fail(error)
                : Effect.die(error),
            ),
          ),
      );

      yield* Effect.logInfo('Template deleted').pipe(
        Effect.annotateLogs({
          actorUserId: user?.id ?? null,
          platformActorId: platformAuthority?.actorId ?? null,
          templateId: id,
          tenantId: tenant.id,
        }),
      );
    }),
  'templates.findOne': ({ id }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:view');
      const { tenant } = yield* RpcAccess.current();

      return yield* Database.use((database) =>
        loadTemplateGraphDetail(database, tenant.id, id),
      );
    }),
  'templates.groupedByCategory': (_payload, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:view');
      const { tenant } = yield* RpcAccess.current();
      const templateCategories = yield* databaseEffect((database) =>
        database.query.eventTemplateCategories.findMany({
          columns: {
            icon: true,
            id: true,
            title: true,
          },
          orderBy: (categories, { asc }) => [asc(categories.title)],
          where: { tenantId: tenant.id },
          with: {
            templates: {
              columns: {
                icon: true,
                id: true,
                title: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        }),
      );

      return templateCategories.map((templateCategory) => ({
        icon: templateCategory.icon,
        id: templateCategory.id,
        templates: templateCategory.templates.map((template) => ({
          icon: template.icon,
          id: template.id,
          title: template.title,
        })),
        title: templateCategory.title,
      }));
    }),
  'templates.update': ({ id, ...input }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:editAll');
      const { tenant } = yield* RpcAccess.current();

      return yield* Database.use((database) =>
        database
          .transaction((transaction) => {
            const transactionalDatabase = Object.assign(transaction, {
              $client: database.$client,
            });
            return Effect.gen(function* () {
              yield* ensureStripeForPaidEventConfiguration(
                transaction,
                tenant.id,
                {
                  addOns: input.addOns,
                  registrationOptions: input.registrationOptions,
                },
              );
              yield* lockTenantRoleGraph(transaction, tenant.id);
              yield* lockTenantCurrencyForFinancialConfiguration(
                transaction,
                tenant.id,
                tenant.currency,
              );
              const lockedTemplates = yield* transaction
                .select({ id: eventTemplates.id })
                .from(eventTemplates)
                .where(
                  and(
                    eq(eventTemplates.id, id),
                    eq(eventTemplates.tenantId, tenant.id),
                  ),
                )
                .for('update');
              if (lockedTemplates.length === 0) {
                return yield* Effect.fail(templateGraphNotFoundError());
              }

              const before = yield* loadTemplateGraphDetail(
                transaction,
                tenant.id,
                id,
              );
              yield* TemplateGraphService.updateTemplate({
                before,
                esnCardEnabled:
                  tenant.discountProviders?.esnCard?.status === 'enabled',
                input,
                templateId: id,
                tenantId: tenant.id,
              }).pipe(Effect.provideService(Database, transactionalDatabase));

              return yield* loadTemplateGraphDetail(transaction, tenant.id, id);
            });
          })
          .pipe(
            Effect.catch((error) =>
              error instanceof RpcBadRequestError
                ? Effect.fail(error)
                : Effect.die(error),
            ),
          ),
      );
    }),
} satisfies Partial<AppRpcHandlers>;
