import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { and, eq, inArray } from 'drizzle-orm';

import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';

type TestDatabase = NodePgDatabase<typeof relations>;

/** Capture the free seed rows before a test replaces a user's registrations. */
export const captureSeededRegistrationSnapshot = async ({
  database,
  eventId,
  tenantId,
  userId,
}: {
  database: TestDatabase;
  eventId: string;
  tenantId: string;
  userId: string;
}) => {
  const registrations = await database.query.eventRegistrations.findMany({
    where: { eventId, tenantId, userId },
  });
  if (registrations.length === 0) {
    return { restore: async () => {} };
  }

  const where = {
    registrationId: { in: registrations.map(({ id }) => id) },
    tenantId,
  };
  const [acquisitions, components] = await Promise.all([
    database.query.registrationAcquisitions.findMany({ where }),
    database.query.registrationAcquisitionComponents.findMany({ where }),
  ]);

  return {
    restore: async () => {
      await database.transaction(async (tx) => {
        await tx.insert(schema.eventRegistrations).values(registrations);
        if (acquisitions.length > 0) {
          await tx.insert(schema.registrationAcquisitions).values(acquisitions);
        }
        if (components.length > 0) {
          await tx
            .insert(schema.registrationAcquisitionComponents)
            .values(components);
        }
      });
    },
  };
};

export const deleteRegistrationAcquisitionLedger = async ({
  database,
  registrationIds,
  tenantId,
}: {
  database: Pick<TestDatabase, 'delete' | 'select'>;
  registrationIds: readonly string[];
  tenantId: string;
}): Promise<void> => {
  if (registrationIds.length === 0) {
    return;
  }

  const ids = [...registrationIds];
  const acquisitions = await database
    .select({ id: schema.registrationAcquisitions.id })
    .from(schema.registrationAcquisitions)
    .where(
      and(
        inArray(schema.registrationAcquisitions.registrationId, ids),
        eq(schema.registrationAcquisitions.tenantId, tenantId),
      ),
    );
  const acquisitionIds = acquisitions.map((acquisition) => acquisition.id);

  await database
    .delete(schema.registrationAcquisitionRefundAllocations)
    .where(
      and(
        inArray(
          schema.registrationAcquisitionRefundAllocations.registrationId,
          ids,
        ),
        eq(schema.registrationAcquisitionRefundAllocations.tenantId, tenantId),
      ),
    );
  if (acquisitionIds.length > 0) {
    await database
      .delete(schema.registrationTransferRefundPlanAcquisitionLinks)
      .where(
        and(
          inArray(
            schema.registrationTransferRefundPlanAcquisitionLinks
              .sourceAcquisitionId,
            acquisitionIds,
          ),
          eq(
            schema.registrationTransferRefundPlanAcquisitionLinks.tenantId,
            tenantId,
          ),
        ),
      );
  }
  await database
    .delete(schema.registrationAcquisitionComponents)
    .where(
      and(
        inArray(schema.registrationAcquisitionComponents.registrationId, ids),
        eq(schema.registrationAcquisitionComponents.tenantId, tenantId),
      ),
    );
  await database
    .delete(schema.registrationAcquisitionPayments)
    .where(
      and(
        inArray(schema.registrationAcquisitionPayments.registrationId, ids),
        eq(schema.registrationAcquisitionPayments.tenantId, tenantId),
      ),
    );
  await database
    .delete(schema.registrationAcquisitions)
    .where(
      and(
        inArray(schema.registrationAcquisitions.registrationId, ids),
        eq(schema.registrationAcquisitions.tenantId, tenantId),
      ),
    );
};

export const deleteRegistrationsWithAcquisitionLedger = async ({
  database,
  eventId,
  registrationOptionId,
  tenantId,
  userId,
}: {
  database: Pick<TestDatabase, 'delete' | 'select'>;
  eventId: string;
  registrationOptionId?: string;
  tenantId: string;
  userId: string;
}): Promise<void> => {
  const registrations = await database
    .select({ id: schema.eventRegistrations.id })
    .from(schema.eventRegistrations)
    .where(
      and(
        eq(schema.eventRegistrations.eventId, eventId),
        eq(schema.eventRegistrations.tenantId, tenantId),
        eq(schema.eventRegistrations.userId, userId),
        registrationOptionId === undefined
          ? undefined
          : eq(
              schema.eventRegistrations.registrationOptionId,
              registrationOptionId,
            ),
      ),
    );
  const registrationIds = registrations.map((registration) => registration.id);
  if (registrationIds.length === 0) {
    return;
  }

  await deleteRegistrationAcquisitionLedger({
    database,
    registrationIds,
    tenantId,
  });
  await database
    .delete(schema.eventRegistrations)
    .where(
      and(
        inArray(schema.eventRegistrations.id, registrationIds),
        eq(schema.eventRegistrations.tenantId, tenantId),
      ),
    );
};
