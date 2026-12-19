export const eventDiscoveryLabel = ({
  announcementRoleCount,
  hasRegistrationOptions,
}: {
  announcementRoleCount: number;
  hasRegistrationOptions: boolean;
}): string =>
  hasRegistrationOptions
    ? 'Based on sign-up choices'
    : announcementRoleCount > 0
      ? 'Shown to selected roles'
      : 'Only through its link';

export const eventDiscoveryDescription = ({
  announcementRoleCount,
  hasRegistrationOptions,
}: {
  announcementRoleCount: number;
  hasRegistrationOptions: boolean;
}): string => {
  if (hasRegistrationOptions) {
    return 'People see this event when at least one sign-up choice is available to them. People who are not signed in see it when a choice is open to new members. The app checks again when they sign up.';
  }
  return announcementRoleCount > 0
    ? 'Members with at least one selected role see this announcement in Events. This setting does not give anyone a role or send a message.'
    : 'This announcement does not appear in Events. People can still open its direct link.';
};

/** Signed-out viewers use the tenant's default user roles. With none, even
 * choices with an empty role list require signing in. */
export const registrationOptionMatchesRoles = ({
  roleIds,
  signedIn,
  viewerRoleIds,
}: {
  roleIds: readonly string[];
  signedIn: boolean;
  viewerRoleIds: ReadonlySet<string>;
}): boolean =>
  roleIds.length === 0
    ? signedIn || viewerRoleIds.size > 0
    : roleIds.some((id) => viewerRoleIds.has(id));
