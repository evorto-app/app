import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  Cause,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Result,
  Schema,
} from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Pool } from 'pg';

import type { RpcRequestContextShape } from '../../../../shared/rpc-contracts/app-rpcs/rpc-request-context.middleware';

import { databaseLayer } from '../../../../db';
import { createId } from '../../../../db/create-id';
import { createNodePgPoolConfig } from '../../../../db/pg-connection-config';
import { relations } from '../../../../db/relations';
import {
  roles,
  rolesToTenantUsers,
  tenants,
  users,
  usersToTenants,
} from '../../../../db/schema';
import { RpcUnauthorizedError } from '../../../../shared/errors/rpc-errors';
import { ALL_PERMISSIONS } from '../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
} from '../../../../shared/rpc-contracts/app-rpcs';
import { SECTION_ADMIN_ROLE } from '../../../../shared/rpc-contracts/app-rpcs/role-write.shared';
import {
  UsersAssignRoles,
  UsersSetHomeTenant,
} from '../../../../shared/rpc-contracts/app-rpcs/users.rpcs';
import { Context as RequestContext } from '../../../../types/custom/context';
import { Tenant } from '../../../../types/custom/tenant';
import { User } from '../../../../types/custom/user';
import {
  resolvePlatformAuthority,
  resolveRequestPermissions,
  resolveUserContext,
} from '../../../context/request-context-resolver';
import { toRpcRequestContext } from '../app-rpcs.request-handler';
import { RpcAccess } from './shared/rpc-access.service';
import { userHandlers } from './users.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}
const pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
const database = drizzle({ client: pool, relations });
const originalTenantId = createId();
const targetTenantId = createId();
const userId = createId();
const membershipId = createId();
const tenant = Schema.decodeUnknownSync(Tenant)({
  cancellationDeadlineHoursBeforeStart: 120,
  currency: 'EUR',
  defaultLocation: null,
  discountProviders: { esnCard: { config: {}, status: 'disabled' } },
  domain: `${targetTenantId}.home-tenant.example`,
  id: targetTenantId,
  maxActiveRegistrationsPerUser: 0,
  name: 'New home organization',
  receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto',
  timezone: 'Europe/Berlin',
  transferDeadlineHoursBeforeStart: 0,
});
const user = Schema.decodeUnknownSync(User)({
  auth0Id: `home-tenant|${userId}`,
  communicationEmail: `${userId}@example.com`,
  email: `${userId}@example.com`,
  firstName: 'Home',
  id: userId,
  lastName: 'Tenant',
  permissions: [],
  roleIds: [],
});
const handlerLayer = Layer.mergeAll(
  databaseLayer.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            DATABASE_TLS_REQUIRED: 'false',
            DATABASE_URL: databaseUrl,
          },
        }),
      ),
    ),
  ),
  RpcAccess.Default,
  Layer.succeed(RpcRequestContext, {
    authData: {},
    authenticated: true,
    permissions: [],
    platformAuthority: null,
    tenant,
    user,
    userAssigned: true,
  }),
);

const changeHomeTenant = () =>
  Effect.runPromiseExit(
    userHandlers['users.setHomeTenant'](undefined, {
      client: new Rpc.ServerClient(1),
      headers: Headers.empty,
      remoteParentSpan: undefined,
      requestId: RpcMessage.RequestId(1),
      rpc: UsersSetHomeTenant.middleware(RpcRequestContextMiddleware),
    }).pipe(Effect.result, Effect.provide(handlerLayer)),
  );

afterAll(async () => {
  await pool.end();
});

describe('home organization changes during registration', () => {
  beforeAll(async () => {
    await database.insert(tenants).values([
      {
        domain: `${originalTenantId}.home-tenant.example`,
        id: originalTenantId,
        name: 'Original home organization',
      },
      { domain: tenant.domain, id: targetTenantId, name: tenant.name },
    ]);
    await database.insert(users).values({
      auth0Id: user.auth0Id,
      communicationEmail: user.communicationEmail,
      email: user.email,
      firstName: user.firstName,
      homeTenantId: originalTenantId,
      id: userId,
      lastName: user.lastName,
    });
  });

  afterAll(async () => {
    await database
      .delete(usersToTenants)
      .where(eq(usersToTenants.id, membershipId));
    await database.delete(users).where(eq(users.id, userId));
    await database
      .delete(tenants)
      .where(inArray(tenants.id, [originalTenantId, targetTenantId]));
  });

  for (const revokeMembership of [false, true]) {
    it(
      revokeMembership
        ? 'rejects membership removed while a home organization change waits'
        : 'allows registration and a home organization change to finish without a deadlock',
      async () => {
        await database
          .update(users)
          .set({ homeTenantId: originalTenantId })
          .where(eq(users.id, userId));
        await database
          .insert(usersToTenants)
          .values({ id: membershipId, tenantId: targetTenantId, userId })
          .onConflictDoNothing();

        const registration = await pool.connect();
        let pendingChange: ReturnType<typeof changeHomeTenant> | undefined;
        try {
          await registration.query('BEGIN');
          await registration.query("SET LOCAL lock_timeout = '3s'");
          await registration.query(
            'SELECT id FROM tenants WHERE id = $1 FOR UPDATE',
            [targetTenantId],
          );
          const backend = await registration.query<{ pid: number }>(
            'SELECT pg_backend_pid() AS pid',
          );
          const blockerPid = backend.rows[0]?.pid;
          if (blockerPid === undefined) {
            throw new Error('Missing registration PostgreSQL backend PID');
          }
          pendingChange = changeHomeTenant();
          await expect
            .poll(
              async () => {
                const blocked = await pool.query<{ blocked: boolean }>(
                  `SELECT EXISTS (
                    SELECT 1 FROM pg_stat_activity
                    WHERE datname = current_database()
                      AND wait_event_type = 'Lock'
                      AND $1 = ANY(pg_blocking_pids(pid))
                  ) AS blocked`,
                  [blockerPid],
                );
                return blocked.rows[0]?.blocked;
              },
              { interval: 10, timeout: 5000 },
            )
            .toBe(true);

          // Paid registration locks the tenant before the same membership.
          // The home-tenant FK check must not reverse that lock order.
          await registration.query(
            'SELECT id FROM users_to_tenants WHERE id = $1 FOR UPDATE',
            [membershipId],
          );
          if (revokeMembership) {
            await registration.query(
              'DELETE FROM users_to_tenants WHERE id = $1',
              [membershipId],
            );
          }
          await registration.query('COMMIT');
          const outcome = await pendingChange;
          if (Exit.isFailure(outcome)) throw Cause.squash(outcome.cause);
          const result = outcome.value;
          if (revokeMembership) {
            expect(Result.isFailure(result)).toBe(true);
            if (Result.isFailure(result)) {
              expect(result.failure).toBeInstanceOf(RpcUnauthorizedError);
            }
          } else {
            expect(result).toEqual(
              Result.succeed({
                homeTenantId: targetTenantId,
                homeTenantName: tenant.name,
              }),
            );
          }
          const persisted = await database.query.users.findFirst({
            columns: { homeTenantId: true },
            where: { id: userId },
          });
          expect(persisted?.homeTenantId).toBe(
            revokeMembership ? originalTenantId : targetTenantId,
          );
        } finally {
          try {
            await registration.query('ROLLBACK');
          } finally {
            registration.release();
            if (pendingChange) await pendingChange;
          }
        }
      },
      15_000,
    );
  }
});

describe('Section Admin role assignment', () => {
  const suffix = createId();
  const tenantId = createId();
  const otherTenantId = createId();
  const sectionAdminRoleId = createId();
  const otherSectionAdminRoleId = createId();
  const memberRoleId = createId();
  const people = {
    admin1: createId(),
    admin2: createId(),
    member: createId(),
    otherAdmin: createId(),
  };
  const memberships = {
    admin1: createId(),
    admin2: createId(),
    member: createId(),
    otherAdmin: createId(),
  };
  type Person = keyof typeof people;

  const makeTenant = (id: string) =>
    Schema.decodeUnknownSync(Tenant)({
      cancellationDeadlineHoursBeforeStart: 120,
      currency: 'EUR',
      defaultLocation: null,
      discountProviders: { esnCard: { config: {}, status: 'disabled' } },
      domain: `${id}.section-admin.example`,
      id,
      maxActiveRegistrationsPerUser: 0,
      name: 'Section Admin organization',
      receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
      refundFeesOnCancellation: true,
      stripeAccountId: null,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 0,
    });
  const sectionAdminTenant = makeTenant(tenantId);
  const sectionAdminDatabaseLayer = databaseLayer.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            DATABASE_TLS_REQUIRED: 'false',
            DATABASE_URL: databaseUrl,
          },
        }),
      ),
    ),
  );

  const platformContext = async (actorId: string) => {
    const authData = {
      email: `${actorId}@example.com`,
      'evorto.app/app_metadata': { platformAdministrator: true },
      sub: `section-admin|${actorId}`,
    };
    const platformAuthority = resolvePlatformAuthority(authData);
    const operator = await Effect.runPromise(
      resolveUserContext({
        isAuthenticated: true,
        oidcUser: authData,
        tenantId,
      }).pipe(Effect.provide(sectionAdminDatabaseLayer)),
    );
    const context = Schema.decodeUnknownSync(RequestContext)({
      authentication: { isAuthenticated: true },
      permissions: resolveRequestPermissions({
        platformAuthority,
        user: operator,
      }),
      platformAuthority,
      tenant: sectionAdminTenant,
      user: operator,
    });
    return Effect.runPromise(toRpcRequestContext(context, authData));
  };

  const memberContext = (actorId: string): RpcRequestContextShape => ({
    authData: {},
    authenticated: true,
    permissions: ['users:assignRoles'],
    platformAuthority: null,
    tenant: sectionAdminTenant,
    user: Schema.decodeUnknownSync(User)({
      auth0Id: `section-admin|${actorId}`,
      communicationEmail: `${actorId}@example.com`,
      email: `${actorId}@example.com`,
      firstName: 'Acting',
      id: actorId,
      lastName: 'User',
      permissions: ['users:assignRoles'],
      roleIds: [],
    }),
    userAssigned: true,
  });

  const assign = (
    actor: Person | RpcRequestContextShape,
    target: Person,
    roleIds: string[],
  ) => {
    const context =
      typeof actor === 'string' ? memberContext(people[actor]) : actor;
    return Effect.runPromise(
      userHandlers['users.assignRoles'](
        { roleIds, userId: people[target] },
        {
          client: new Rpc.ServerClient(1),
          headers: Headers.empty,
          remoteParentSpan: undefined,
          requestId: RpcMessage.RequestId(1),
          rpc: UsersAssignRoles.middleware(RpcRequestContextMiddleware),
        },
      ).pipe(
        Effect.result,
        Effect.provide(
          Layer.mergeAll(
            sectionAdminDatabaseLayer,
            RpcAccess.Default,
            Layer.succeed(RpcRequestContext, context),
          ),
        ),
      ),
    );
  };

  const holders = async () => {
    const rows = await database
      .select({ userTenantId: rolesToTenantUsers.userTenantId })
      .from(rolesToTenantUsers)
      .where(eq(rolesToTenantUsers.roleId, sectionAdminRoleId));
    return rows.map((row) => row.userTenantId).toSorted();
  };
  const setHolders = async (...holding: Person[]) => {
    await database
      .delete(rolesToTenantUsers)
      .where(eq(rolesToTenantUsers.tenantId, tenantId));
    await database
      .delete(rolesToTenantUsers)
      .where(eq(rolesToTenantUsers.tenantId, otherTenantId));
    await database.insert(rolesToTenantUsers).values([
      ...holding.map((person) => ({
        roleId: sectionAdminRoleId,
        tenantId,
        userTenantId: memberships[person],
      })),
      {
        roleId: otherSectionAdminRoleId,
        tenantId: otherTenantId,
        userTenantId: memberships.otherAdmin,
      },
    ]);
  };
  const expectLastSectionAdmin = (
    result: Awaited<ReturnType<typeof assign>>,
  ) => {
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({
        _tag: 'UserLastSectionAdminError',
      });
    }
  };

  beforeAll(async () => {
    await database.insert(tenants).values([
      { domain: sectionAdminTenant.domain, id: tenantId, name: `SA ${suffix}` },
      {
        domain: `${otherTenantId}.section-admin.example`,
        id: otherTenantId,
        name: `SA other ${suffix}`,
      },
    ]);
    await database.insert(users).values(
      (Object.keys(people) as Person[]).map((person) => ({
        auth0Id: `section-admin|${people[person]}`,
        communicationEmail: `${people[person]}@example.com`,
        email: `${people[person]}@example.com`,
        firstName: person,
        id: people[person],
        lastName: 'Section Admin test',
      })),
    );
    await database.insert(usersToTenants).values(
      (Object.keys(people) as Person[]).map((person) => ({
        id: memberships[person],
        tenantId: person === 'otherAdmin' ? otherTenantId : tenantId,
        userId: people[person],
      })),
    );
    await database.insert(roles).values([
      { ...SECTION_ADMIN_ROLE, id: sectionAdminRoleId, tenantId },
      {
        ...SECTION_ADMIN_ROLE,
        id: otherSectionAdminRoleId,
        tenantId: otherTenantId,
      },
      {
        id: memberRoleId,
        name: 'Member',
        permissions: ['users:viewAll'],
        tenantId,
      },
    ]);
  });

  afterAll(async () => {
    const tenantIds = [tenantId, otherTenantId];
    await database
      .delete(rolesToTenantUsers)
      .where(inArray(rolesToTenantUsers.tenantId, tenantIds));
    await database
      .delete(usersToTenants)
      .where(inArray(usersToTenants.tenantId, tenantIds));
    await database
      .delete(users)
      .where(inArray(users.id, Object.values(people)));
    await database.delete(roles).where(inArray(roles.tenantId, tenantIds));
    await database.delete(tenants).where(inArray(tenants.id, tenantIds));
  });

  it('lets exactly one of two Section Admins remove the other', async () => {
    await setHolders('admin1', 'admin2');

    const results = await Promise.all([
      assign('admin1', 'admin2', [memberRoleId]),
      assign('admin2', 'admin1', [memberRoleId]),
    ]);

    expect(results.filter((result) => Result.isSuccess(result))).toHaveLength(
      1,
    );
    const failed = results.find((result) => Result.isFailure(result));
    if (!failed || !Result.isFailure(failed)) {
      throw new Error('Expected one removal to fail');
    }
    // The slower one had already lost the role when its turn came.
    expect(failed.failure).toMatchObject({ _tag: 'RpcForbiddenError' });
    expect(await holders()).toHaveLength(1);
  }, 15_000);

  it('refuses a former Section Admin whose request was still waiting', async () => {
    await setHolders('admin2');

    const result = await assign('admin1', 'admin1', [sectionAdminRoleId]);

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: 'RpcForbiddenError' });
    }
    expect(await holders()).toEqual([memberships.admin2]);
  });

  it('lets exactly one of two Section Admins step down at once', async () => {
    await setHolders('admin1', 'admin2');

    const results = await Promise.all([
      assign('admin1', 'admin1', [memberRoleId]),
      assign('admin2', 'admin2', [memberRoleId]),
    ]);

    expect(results.filter((result) => Result.isSuccess(result))).toHaveLength(
      1,
    );
    const failed = results.find((result) => Result.isFailure(result));
    if (!failed) throw new Error('Expected one step-down to fail');
    expectLastSectionAdmin(failed);
    expect(await holders()).toHaveLength(1);
  }, 15_000);

  it('removes one of two Section Admins', async () => {
    await setHolders('admin1', 'admin2');

    const result = await assign('admin1', 'admin2', [memberRoleId]);

    expect(Result.isSuccess(result)).toBe(true);
    expect(await holders()).toEqual([memberships.admin1]);
  });

  it('keeps the last Section Admin and leaves assignments unchanged', async () => {
    await setHolders('admin1');

    const operator = await platformContext(people.member);
    expectLastSectionAdmin(await assign(operator, 'admin1', [memberRoleId]));
    expectLastSectionAdmin(await assign('admin1', 'admin1', [memberRoleId]));

    expect(await holders()).toEqual([memberships.admin1]);
  });

  it('does not count a Section Admin of another organization', async () => {
    await setHolders('admin1');

    const operator = await platformContext(people.member);
    expectLastSectionAdmin(await assign(operator, 'admin1', []));
    expect(await holders()).toEqual([memberships.admin1]);
  });

  it('assigns the first Section Admin of an organization without one', async () => {
    await setHolders();

    const operator = await platformContext(people.member);
    const result = await assign(operator, 'member', [sectionAdminRoleId]);

    expect(Result.isSuccess(result)).toBe(true);
    expect(await holders()).toEqual([memberships.member]);
  });

  it('lets a platform administrator from another organization appoint the first Section Admin without joining', async () => {
    await setHolders();
    const membershipsFor = (userId: string) =>
      database
        .select({ id: usersToTenants.id, tenantId: usersToTenants.tenantId })
        .from(usersToTenants)
        .where(eq(usersToTenants.userId, userId));
    const operatorMemberships = [
      { id: memberships.otherAdmin, tenantId: otherTenantId },
    ];
    expect(await membershipsFor(people.otherAdmin)).toEqual(
      operatorMemberships,
    );
    expect(await membershipsFor(people.member)).toEqual([
      { id: memberships.member, tenantId },
    ]);
    expect(await holders()).toEqual([]);

    const operator = await platformContext(people.otherAdmin);
    expect(operator.userAssigned).toBe(true);
    expect(operator.user?.id).toBe(people.otherAdmin);
    expect(operator.user?.roleIds).toEqual([]);
    expect(operator.user?.permissions).toEqual(ALL_PERMISSIONS);
    expect(operator.permissions).toEqual([
      'globalAdmin:manageTenants',
      ...ALL_PERMISSIONS,
    ]);

    const result = await assign(operator, 'member', [sectionAdminRoleId]);

    expect(Result.isSuccess(result)).toBe(true);
    expect(await holders()).toEqual([memberships.member]);
    expect(await membershipsFor(people.otherAdmin)).toEqual(
      operatorMemberships,
    );
  });

  it('allows keeping the Section Admin role while changing other roles', async () => {
    await setHolders('admin1');

    const result = await assign('admin1', 'admin1', [
      sectionAdminRoleId,
      memberRoleId,
    ]);

    expect(Result.isSuccess(result)).toBe(true);
    expect(await holders()).toEqual([memberships.admin1]);
  });
});
