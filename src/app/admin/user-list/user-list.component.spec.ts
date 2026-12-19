import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatPaginatorHarness } from '@angular/material/paginator/testing';
import { provideRouter } from '@angular/router';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationService } from '../../core/notification.service';
import { PermissionsService } from '../../core/permissions.service';
import { MemberOnboardingAnswersDialogComponent } from './member-onboarding-answers-dialog.component';
import { UserListComponent, UserListOperations } from './user-list.component';

const findUsers = vi.fn();
const findRoles = vi.fn();
const canAssignRoles = signal(false);
const openDialog = vi.fn();

const normalizeText = (fixture: ComponentFixture<UserListComponent>) =>
  fixture.nativeElement.textContent.replaceAll(/\s+/g, ' ').trim();

describe('UserListComponent load recovery', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    canAssignRoles.set(false);
    openDialog.mockReset();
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
              mutationFn: async () => true,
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
            usersFilter: () => ({ queryKey: ['users'] }),
          },
        },
        {
          provide: PermissionsService,
          useValue: {
            hasPermission: () => canAssignRoles.asReadonly(),
          },
        },
        { provide: MatDialog, useValue: { open: openDialog } },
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

  it('opens the onboarding answers of the chosen member', async () => {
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
        {
          email: 'sam@example.org',
          firstName: 'Sam',
          id: 'user-2',
          lastName: 'Rivera',
          roleIds: [],
          roles: [],
        },
      ],
      usersCount: 2,
    });

    const fixture = TestBed.createComponent(UserListComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('sam@example.org');
    });

    expect(normalizeText(fixture)).toContain('Onboarding');
    const buttons: HTMLButtonElement[] = [
      ...fixture.nativeElement.querySelectorAll(
        ':scope .mat-column-onboarding button[aria-label^="View answers to onboarding questions:"]',
      ),
    ];
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'View answers to onboarding questions: Alex Morgan',
      'View answers to onboarding questions: Sam Rivera',
    ]);
    expect(buttons[1]?.textContent?.trim()).toBe('View answers');

    buttons[1]?.click();
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(openDialog).toHaveBeenCalledWith(
      MemberOnboardingAnswersDialogComponent,
      expect.objectContaining({
        data: { memberName: 'Sam Rivera', userId: 'user-2' },
      }),
    );
  });
});
