import { PermissionSchema } from '@shared/permissions/permissions';
import { Schema } from 'effect';

export const ROLE_NAME_MAX_LENGTH = 100;
export const ROLE_DESCRIPTION_MAX_LENGTH = 500;

// The fixed name of the built-in role. Together with the unique role name per
// tenant it keeps that role to one per tenant.
export const SECTION_ADMIN_ROLE_NAME = 'Section Admin';

// What every tenant stores for the built-in role. It stores no permissions:
// `resolveRolePermissions` grants them.
export const SECTION_ADMIN_ROLE = {
  defaultOrganizerRole: false,
  defaultUserRole: false,
  description: 'Manages roles and decides who has them.',
  displayInHub: false,
  name: SECTION_ADMIN_ROLE_NAME,
  sectionAdminRole: true,
};

export const RoleWriteInput = Schema.Struct({
  defaultOrganizerRole: Schema.Boolean,
  defaultUserRole: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  displayInHub: Schema.Boolean,
  name: Schema.String,
  permissions: Schema.mutable(Schema.Array(PermissionSchema)),
});

export type RoleWriteInput = Schema.Schema.Type<typeof RoleWriteInput>;

export class RoleNameAlreadyExistsError extends Schema.TaggedError<RoleNameAlreadyExistsError>()(
  'RoleNameAlreadyExistsError',
  {
    message: Schema.String,
    name: Schema.String,
  },
) {}

export class RoleWriteValidationError extends Schema.TaggedError<RoleWriteValidationError>()(
  'RoleWriteValidationError',
  {
    field: Schema.Literals(['description', 'name', 'permissions']),
    message: Schema.String,
  },
) {}
