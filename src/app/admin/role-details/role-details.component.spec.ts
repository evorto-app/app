import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { createRpcQueryOptions } from '@heddendorp/effect-angular-query';
import {
  RpcForbiddenError,
  RpcInternalServerError,
} from '@shared/errors/rpc-errors';
import { AdminRoleNotFoundError } from '@shared/rpc-contracts/app-rpcs/admin.errors';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type TenantPermission } from '../../../shared/permissions/permissions';
import { type AdminRoleRecord } from '../../../shared/rpc-contracts/app-rpcs/admin.rpcs';
import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import { RoleDetailsComponent } from './role-details.component';

type FindRoleOptions = ReturnType<
  typeof AppRpc.injectClient
>['admin']['roles']['findOne']['queryOptions'];
const findRole = vi.fn<() => Promise<AdminRoleRecord>>();
const queryOptions = (
  input: Parameters<FindRoleOptions>[0],
): ReturnType<FindRoleOptions> =>
  createRpcQueryOptions({
    input,
    pathSegments: ['admin', 'roles', 'findOne'],
    queryFn: findRole,
    type: 'query',
  });

describe('RoleDetailsComponent effective permissions', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    findRole.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
    await TestBed.configureTestingModule({
      imports: [RoleDetailsComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        {
          provide: APP_RPC_CLIENT,
          useValue: { admin: { roles: { findOne: { queryOptions } } } },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    queryClient.clear();
    TestBed.resetTestingModule();
  });

  it.each<{ permissions: TenantPermission[]; visible: string[] }>([
    { permissions: [], visible: [] },
    {
      permissions: ['receipts:approveOwn'],
      visible: ['Receipt exceptions', 'Approve own receipts'],
    },
    {
      permissions: ['admin:*', 'users:*'],
      visible: [
        'Change organization settings',
        'Manage tax rates',
        'View all members',
      ],
    },
    {
      permissions: ['users:assignRoles'],
      visible: ['Assign member roles', 'View all members'],
    },
  ])(
    'renders capabilities granted by $permissions',
    async ({ permissions, visible }) => {
      findRole.mockResolvedValue({
        defaultOrganizerRole: false,
        defaultUserRole: false,
        description: null,
        displayInHub: false,
        id: 'role-1',
        name: 'Organization support',
        permissions,
        sectionAdminRole: false,
        sortOrder: 0,
      });
      const fixture = TestBed.createComponent(RoleDetailsComponent);
      fixture.componentRef.setInput('roleId', 'role-1');
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        const element: unknown = fixture.nativeElement;
        if (!(element instanceof HTMLElement)) {
          throw new TypeError(
            'Expected the role details root to be an HTML element',
          );
        }
        const content = element.textContent;
        expect(content).toContain('Organization support');
        if (!permissions.includes('receipts:approveOwn')) {
          expect(content).not.toContain('Receipt exceptions');
        }
        for (const label of visible) expect(content).toContain(label);
        expect(content).not.toContain('Create events');
      });
      expect(findRole).toHaveBeenCalledTimes(1);
    },
  );
  const renderRole = async (role: Partial<AdminRoleRecord>) => {
    findRole.mockResolvedValue({
      defaultOrganizerRole: false,
      defaultUserRole: false,
      description: null,
      displayInHub: false,
      id: 'role-1',
      name: 'Some role',
      permissions: [],
      sectionAdminRole: false,
      sortOrder: 0,
      ...role,
    });
    const fixture = TestBed.createComponent(RoleDetailsComponent);
    fixture.componentRef.setInput('roleId', 'role-1');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.textContent).toContain(role.name ?? 'Some role');
    });
    return root;
  };

  it('offers no edit link and explains the built-in role', async () => {
    const root = await renderRole({
      name: 'Section Admin',
      permissions: ['admin:manageRoles', 'users:assignRoles'],
      sectionAdminRole: true,
    });
    expect(root.querySelector('a[aria-label="Edit role"]')).toBeNull();
    expect(root.textContent).toContain(
      "Section Admins have every permission in this organization, including ones added later. This role can't be changed.",
    );
    expect(root.textContent).toContain('Manage roles');
  });

  it('links a custom role to its edit page', async () => {
    const root = await renderRole({ name: 'Support team' });
    const edit = root.querySelector('a[aria-label="Edit role"]');
    expect(edit?.getAttribute('href')).toBe('/admin/roles/role-1/edit');
    expect(root.textContent).not.toContain("This role can't be changed.");
  });

  it('shows no edit link before the role has loaded', () => {
    findRole.mockReturnValue(new Promise<AdminRoleRecord>(vi.fn()));
    const fixture = TestBed.createComponent(RoleDetailsComponent);
    fixture.componentRef.setInput('roleId', 'role-1');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('a[aria-label="Edit role"]')).toBeNull();
  });

  it.each([
    {
      error: new AdminRoleNotFoundError({ message: 'Role not found' }),
      expected: 'Role not found',
    },
    {
      error: new RpcForbiddenError({
        message: 'private authorization details',
      }),
      expected: "We couldn't load this role.",
    },
    {
      error: new RpcInternalServerError({
        message: 'private database details',
      }),
      expected: "We couldn't load this role.",
    },
    {
      error: new Error('private transport details'),
      expected: "We couldn't load this role.",
    },
  ])(
    'distinguishes a deleted role without exposing unsafe failures: $expected',
    async ({ error, expected }) => {
      findRole.mockRejectedValueOnce(error).mockResolvedValueOnce({
        defaultOrganizerRole: false,
        defaultUserRole: false,
        description: null,
        displayInHub: false,
        id: 'role-1',
        name: 'Restored role',
        permissions: [],
        sectionAdminRole: false,
        sortOrder: 0,
      });
      const fixture = TestBed.createComponent(RoleDetailsComponent);
      fixture.componentRef.setInput('roleId', 'role-1');
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(
          fixture.nativeElement.querySelector(':scope [role="alert"] p')
            ?.textContent,
        ).toBe(expected);
      });
      expect(findRole).toHaveBeenCalledTimes(1);
      const root: HTMLElement = fixture.nativeElement;
      const retry = root.querySelector<HTMLButtonElement>(
        ':scope [role="alert"] button',
      );
      if (!retry) throw new Error('Role retry button was not rendered');
      expect(retry.textContent?.trim()).toBe('Try again');
      expect(retry.disabled).toBe(false);
      retry.click();

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(findRole).toHaveBeenCalledTimes(2);
        expect(root.querySelector('[role="alert"]')).toBeNull();
        expect(root.textContent).toContain('Restored role');
      });
    },
  );
});
