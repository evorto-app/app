import { RpcBadRequestError } from '@shared/errors/rpc-errors';
import { TemplateCategoryNotFoundError } from '@shared/rpc-contracts/app-rpcs/template-categories.errors';
import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';

import type { AppRpcHandlers } from './shared/handler-types';

import { Database, type DatabaseClient } from '../../../../db';
import { eventTemplateCategories, eventTemplates } from '../../../../db/schema';
import { lockTenantRoleGraph } from '../../../roles/tenant-role-graph';
import { RpcAccess } from './shared/rpc-access.service';

const databaseEffect = <A>(
  operation: (database: DatabaseClient) => Effect.Effect<A, unknown, never>,
): Effect.Effect<A, never, Database> =>
  Database.use((database) => operation(database).pipe(Effect.orDie));

export const templateCategoryHandlers = {
  'templateCategories.create': ({ icon, title }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:manageCategories');
      const { tenant } = yield* RpcAccess.current();

      yield* databaseEffect((database) =>
        database.insert(eventTemplateCategories).values({
          icon,
          tenantId: tenant.id,
          title,
        }),
      );
    }),
  'templateCategories.delete': ({ id }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:manageCategories');
      const { platformAuthority, tenant, user } = yield* RpcAccess.current();

      yield* Database.use((database) =>
        database
          .transaction((transaction) =>
            Effect.gen(function* () {
              // Template create and update hold this lock while they read
              // their category. Taking it first makes a concurrent template
              // save end with its clean "category not found" error instead of
              // a foreign key failure.
              yield* lockTenantRoleGraph(transaction, tenant.id);
              const lockedCategories = yield* transaction
                .select({ id: eventTemplateCategories.id })
                .from(eventTemplateCategories)
                .where(
                  and(
                    eq(eventTemplateCategories.id, id),
                    eq(eventTemplateCategories.tenantId, tenant.id),
                  ),
                )
                .for('update');
              if (lockedCategories.length === 0) {
                return yield* Effect.fail(
                  new TemplateCategoryNotFoundError({
                    id,
                    message: 'Category not found',
                  }),
                );
              }

              const templates = yield* transaction
                .select({ id: eventTemplates.id })
                .from(eventTemplates)
                .where(
                  and(
                    eq(eventTemplates.categoryId, id),
                    eq(eventTemplates.tenantId, tenant.id),
                  ),
                )
                .limit(1);
              if (templates.length > 0) {
                return yield* Effect.fail(
                  new RpcBadRequestError({
                    message:
                      "This category can't be deleted because it still contains templates. Move or delete them first.",
                    reason: 'templateCategoryInUse',
                  }),
                );
              }

              const deletedCategories = yield* transaction
                .delete(eventTemplateCategories)
                .where(
                  and(
                    eq(eventTemplateCategories.id, id),
                    eq(eventTemplateCategories.tenantId, tenant.id),
                  ),
                )
                .returning({ id: eventTemplateCategories.id });
              if (deletedCategories.length === 0) {
                return yield* Effect.die(
                  new Error(
                    `Locked category ${id} was not deleted for tenant ${tenant.id}`,
                  ),
                );
              }
            }),
          )
          .pipe(
            Effect.catch((error) =>
              error instanceof RpcBadRequestError ||
              error instanceof TemplateCategoryNotFoundError
                ? Effect.fail(error)
                : Effect.die(error),
            ),
          ),
      );

      yield* Effect.logInfo('Template category deleted').pipe(
        Effect.annotateLogs({
          actorUserId: user?.id ?? null,
          categoryId: id,
          platformActorId: platformAuthority?.actorId ?? null,
          tenantId: tenant.id,
        }),
      );
    }),
  'templateCategories.findMany': (_payload, _options) =>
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
          where: { tenantId: tenant.id },
        }),
      );

      return templateCategories;
    }),
  'templateCategories.update': ({ icon, id, title }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('templates:manageCategories');
      const { tenant } = yield* RpcAccess.current();
      const updatedCategories = yield* databaseEffect((database) =>
        database
          .update(eventTemplateCategories)
          .set({
            icon,
            title,
          })
          .where(
            and(
              eq(eventTemplateCategories.tenantId, tenant.id),
              eq(eventTemplateCategories.id, id),
            ),
          )
          .returning({
            icon: eventTemplateCategories.icon,
            id: eventTemplateCategories.id,
            title: eventTemplateCategories.title,
          }),
      );
      const updatedCategory = updatedCategories[0];
      if (!updatedCategory) {
        return yield* Effect.fail(
          new TemplateCategoryNotFoundError({
            id,
            message: 'Category not found',
          }),
        );
      }

      return updatedCategory;
    }),
} satisfies Partial<AppRpcHandlers>;
