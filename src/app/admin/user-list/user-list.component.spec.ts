import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { DOCUMENT } from '@angular/common';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatPaginatorHarness } from '@angular/material/paginator/testing';
import { MatSelectHarness } from '@angular/material/select/testing';
import { provideRouter } from '@angular/router';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { UserLastSectionAdminError } from '@shared/rpc-contracts/app-rpcs/users.errors';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationService } from '../../core/notification.service';
import { PermissionsService } from '../../core/permissions.service';
import { UserListComponent, UserListOperations } from './user-list.component';

const maybeSelf = vi.fn<() => Promise<null | { id: string }>>();
const findUsers = vi.fn();
const findRoles = vi.fn();
const assignRoles = vi.fn<(input: unknown) => Promise<boolean>>();
const canAssignRoles = signal(false);

const normalizeText = (fixture: ComponentFixture<UserListComponent>) =>
  fixture.nativeElement.textContent.replaceAll(/\s+/g, ' ').trim();

describe('UserListComponent load recovery', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    canAssignRoles.set(false);
    maybeSelf.mockReset().mockResolvedValue({ id: 'other-user' });
    assignRoles.mockReset().mockResolvedValue(true);
    findRoles.mockReset();
    findRoles.mockResolvedValue([]);
    findUsers.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          gcTime: 0,
          retry: false,
        },
      },
    });

    await TestBed.configureTestingModule({
      imports: [UserListComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        {
          provide: UserListOperations,
          useValue: {
            assignRoles: () => ({
              mutationFn: assignRoles,
              mutationKey: ['assign-roles'],
            }),
            findRoles: () => ({
              queryFn: findRoles,
              queryKey: ['roles'],
            }),
            findUsers: (filter: object) => ({
              queryFn: () => findUsers(filter),
              queryKey: ['users', filter],
            }),
            maybeSelf: () => ({ queryFn: maybeSelf, queryKey: ['self'] }),
            usersFilter: () => ({ queryKey: ['users'] }),
          },
        },
        {
          provide: PermissionsService,
          useValue: {
            hasPermission: () => canAssignRoles.asReadonly(),
          },
        },
        {
          provide: NotificationService,
          useValue: {
            showError: vi.fn(),
            showSuccess: vi.fn(),
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('keeps the selected page size and next offset after a pending reload', async () => {
    const users = Array.from({ length: 75 }, (_, index) => ({
      email: `member-${index}@example.org`,
      firstName: 'Member',
      id: `user-${index}`,
      lastName: String(index),
      roleIds: [],
      roles: [],
    }));
    const firstPage = { users: users.slice(0, 25), usersCount: users.length };
    let completeReload: () => void = () => {
      throw new Error('Expected the member page resolver to be initialized');
    };
    const pendingPage = new Promise<typeof firstPage>((resolve) => {
      completeReload = () => resolve(firstPage);
    });
    findUsers
      .mockResolvedValueOnce({ users, usersCount: users.length })
      .mockReturnValueOnce(pendingPage)
      .mockResolvedValue({
        users: users.slice(25, 50),
        usersCount: users.length,
      });

    try {
      const fixture = TestBed.createComponent(UserListComponent);
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(normalizeText(fixture)).toContain('member-0@example.org');
      });
      const loader = TestbedHarnessEnvironment.loader(fixture);
      const initialPaginator = await loader.getHarness(MatPaginatorHarness);
      await initialPaginator.setPageSize(25);

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(findUsers).toHaveBeenLastCalledWith({ limit: 25, offset: 0 });
        expect(normalizeText(fixture)).toContain('Loading members…');
      });
      expect(await loader.hasHarness(MatPaginatorHarness)).toBe(false);

      completeReload();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(normalizeText(fixture)).toContain('member-0@example.org');
      });
      const reloadedPaginator = await loader.getHarness(MatPaginatorHarness);
      expect(await reloadedPaginator.getPageSize()).toBe(25);
      expect(await reloadedPaginator.isNextPageDisabled()).toBe(false);
      await reloadedPaginator.goToNextPage();

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(findUsers).toHaveBeenLastCalledWith({ limit: 25, offset: 25 });
        expect(normalizeText(fixture)).toContain('member-25@example.org');
      });
      const nextPaginator = await loader.getHarness(MatPaginatorHarness);
      expect(await nextPaginator.getPageSize()).toBe(25);
    } finally {
      completeReload();
    }
  });

  it('announces a failed first load and retries the users query', async () => {
    findUsers
      .mockRejectedValueOnce(new Error('Users unavailable'))
      .mockResolvedValue({
        users: [
          {
            email: 'alex@example.org',
            firstName: 'Alex',
            id: 'user-1',
            lastName: 'Morgan',
            roleIds: [],
            roles: [],
          },
        ],
        usersCount: 1,
      });

    const fixture = TestBed.createComponent(UserListComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Members could not be loaded');
    });

    const alert: HTMLElement | null =
      fixture.nativeElement.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(
      'No members are shown. Select Try again.',
    );

    const retryButton: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('button');
    expect(retryButton?.textContent?.trim()).toBe('Try again');
    retryButton?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('alex@example.org');
    });
    expect(findUsers).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps users visible and retries role options independently', async () => {
    canAssignRoles.set(true);
    findUsers.mockResolvedValue({
      users: [
        {
          email: 'alex@example.org',
          firstName: 'Alex',
          id: 'user-1',
          lastName: 'Morgan',
          roleIds: [],
          roles: [],
        },
      ],
      usersCount: 1,
    });
    findRoles
      .mockRejectedValueOnce(new Error('Roles unavailable'))
      .mockResolvedValue([
        {
          id: 'role-1',
          name: 'Organizer',
        },
      ]);

    const fixture = TestBed.createComponent(UserListComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Roles could not be loaded');
    });
    expect(normalizeText(fixture)).toContain('alex@example.org');

    const alert: HTMLElement | null =
      fixture.nativeElement.querySelector('[role="alert"]');
    const retryButton: HTMLButtonElement | null =
      alert?.querySelector('button') ?? null;
    expect(retryButton).not.toBeNull();
    retryButton?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).not.toContain('Roles could not be loaded');
    });
    expect(findRoles).toHaveBeenCalledTimes(2);
    expect(normalizeText(fixture)).toContain('alex@example.org');
  });

  describe('role assignment', () => {
    const observeReload = () => {
      const view = TestBed.inject(DOCUMENT).defaultView;
      if (!view) throw new Error('Expected a test window');
      return vi.spyOn(view.location, 'reload').mockImplementation(() => {
        // Observe the reload without navigating away from the test document.
      });
    };

    const roles = [
      { id: 'role-admin', name: 'Section Admin', sectionAdminRole: true },
      { id: 'role-support', name: 'Support', sectionAdminRole: false },
    ];

    const renderAssignableMember = async () => {
      canAssignRoles.set(true);
      findRoles.mockResolvedValue(roles);
      findUsers.mockResolvedValue({
        users: [
          {
            email: 'alex@example.org',
            firstName: 'Alex',
            id: 'user-1',
            lastName: 'Morgan',
            roleIds: ['role-admin'],
            roles: ['Section Admin'],
          },
        ],
        usersCount: 1,
      });
      const fixture = TestBed.createComponent(UserListComponent);
      fixture.detectChanges();
      const loader = TestbedHarnessEnvironment.loader(fixture);
      let select: MatSelectHarness | undefined;
      await vi.waitFor(async () => {
        fixture.detectChanges();
        select = await loader.getHarness(MatSelectHarness);
        expect(await select.isDisabled()).toBe(false);
      });
      if (!select) throw new Error('Expected the role select');
      return { fixture, select };
    };

    const addSupportRole = async (select: MatSelectHarness) => {
      await select.open();
      await select.clickOptions({ text: 'Support' });
      await select.close();
    };

    it.each([
      { actor: { id: 'user-1' }, scenario: 'editing own roles' },
      { actor: null, scenario: 'unable to identify the editor' },
    ])('reloads and hides stale controls when $scenario', async ({ actor }) => {
      const reload = observeReload();
      maybeSelf.mockResolvedValue(actor);
      const { fixture, select } = await renderAssignableMember();
      await addSupportRole(select);

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(
          fixture.nativeElement.querySelector(':scope table mat-select'),
        ).toBeNull();
      });
      expect(findUsers).toHaveBeenCalledTimes(1);
    });

    it('retires assignment controls and explains a definite assignment denial', async () => {
      const reload = observeReload();
      assignRoles.mockRejectedValueOnce(
        new RpcForbiddenError({
          message: 'Internal detail',
          permission: 'users:assignRoles',
        }),
      );
      const { fixture, select } = await renderAssignableMember();
      await addSupportRole(select);

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(
          TestBed.inject(NotificationService).showError,
        ).toHaveBeenCalledWith(
          'You can no longer assign roles. Nothing was saved. Reload the page to refresh your access.',
        );
        expect(
          fixture.nativeElement.querySelector(':scope table mat-select'),
        ).toBeNull();
      });
      expect(reload).not.toHaveBeenCalled();
    });

    it('shows the last-admin message and restores the saved roles', async () => {
      assignRoles.mockRejectedValueOnce(
        new UserLastSectionAdminError({
          message:
            'Every organization needs at least one Section Admin. Give someone else the Section Admin role first.',
        }),
      );
      const { fixture, select } = await renderAssignableMember();
      await addSupportRole(select);

      await vi.waitFor(async () => {
        fixture.detectChanges();
        expect(
          TestBed.inject(NotificationService).showError,
        ).toHaveBeenCalledWith(
          'Every organization needs at least one Section Admin. Give someone else the Section Admin role first.',
        );
        expect(await select.getValueText()).toBe('Section Admin');
      });
    });

    it.each([
      new Error('network down'),
      new RpcForbiddenError({
        message: 'Internal detail',
        permission: 'users:viewAll',
      }),
    ])(
      'keeps the generic fallback and restores the selection for %s',
      async (error) => {
        const reload = observeReload();
        maybeSelf.mockResolvedValue({ id: 'user-1' });
        assignRoles.mockRejectedValueOnce(error);
        const { fixture, select } = await renderAssignableMember();
        await addSupportRole(select);

        await vi.waitFor(async () => {
          fixture.detectChanges();
          expect(
            TestBed.inject(NotificationService).showError,
          ).toHaveBeenCalledWith(
            'The member roles could not be updated. Try again.',
          );
          expect(await select.getValueText()).toBe('Section Admin');
        });
        expect(reload).not.toHaveBeenCalled();
      },
    );

    it('keeps the new choice after a successful save for someone else', async () => {
      const reload = observeReload();
      const { fixture, select } = await renderAssignableMember();
      await addSupportRole(select);

      await vi.waitFor(async () => {
        fixture.detectChanges();
        expect(
          TestBed.inject(NotificationService).showSuccess,
        ).toHaveBeenCalledWith('Member roles updated');
        expect(await select.getValueText()).toBe('Section Admin, Support');
      });
      expect(reload).not.toHaveBeenCalled();
      expect(assignRoles.mock.calls[0][0]).toEqual({
        roleIds: ['role-admin', 'role-support'],
        userId: 'user-1',
      });
    });
  });
});
