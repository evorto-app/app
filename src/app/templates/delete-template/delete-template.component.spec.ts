import '@angular/compiler';
import { OverlayContainer } from '@angular/cdk/overlay';
import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialog,
} from '@angular/material/dialog';
import { provideRouter, Router } from '@angular/router';
import { createRpcQueryFilter } from '@heddendorp/effect-angular-query';
import { RpcBadRequestError } from '@shared/errors/rpc-errors';
import { Permission } from '@shared/permissions/permissions';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import { PermissionsService } from '../../core/permissions.service';
import { DeleteTemplateComponent } from './delete-template.component';

describe('DeleteTemplateComponent', () => {
  const deleteTemplate = vi.fn<(payload: { id: string }) => Promise<void>>();
  const showSuccess = vi.fn<(message: string) => void>();
  const findOneKey = (id: string) => ['templates', 'findOne', { id }];
  let appRef: ApplicationRef;
  let fixture: ComponentFixture<DeleteTemplateComponent>;
  let granted: Permission[];
  let navigate: MockInstance<Router['navigate']>;
  let overlay: HTMLElement;
  let queryClient: QueryClient;
  let root: HTMLElement;

  const buttons = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLButtonElement>('button'),
  ];
  const button = (container: HTMLElement, text: string) => {
    const found = buttons(container).find(
      (element) => element.textContent?.trim() === text,
    );
    if (!found) throw new Error(`Expected the ${text} button.`);
    return found;
  };
  const settle = async (check: () => void) => {
    await vi.waitFor(() => {
      appRef.tick();
      fixture.detectChanges();
      check();
    });
  };
  const create = async (permissions: Permission[]) => {
    granted = permissions;
    fixture = TestBed.createComponent(DeleteTemplateComponent);
    fixture.componentRef.setInput('templateId', 'template-1');
    fixture.componentRef.setInput('templateTitle', 'City tour');
    fixture.detectChanges();
    const element: unknown = fixture.nativeElement;
    if (!(element instanceof HTMLElement))
      throw new Error('Expected the component root.');
    root = element;
  };
  const confirm = async () => {
    button(root, 'Delete template').click();
    await settle(() =>
      expect(button(overlay, 'Delete template')).toBeDefined(),
    );
    button(overlay, 'Delete template').click();
  };

  beforeEach(async () => {
    deleteTemplate.mockReset().mockResolvedValue(undefined);
    showSuccess.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { gcTime: 0, retry: false },
        queries: { gcTime: Infinity, retry: false, staleTime: Infinity },
      },
    });
    await TestBed.configureTestingModule({
      imports: [DeleteTemplateComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        {
          provide: MAT_DIALOG_DEFAULT_OPTIONS,
          useValue: { enterAnimationDuration: 0, exitAnimationDuration: 0 },
        },
        {
          provide: PermissionsService,
          useValue: {
            hasPermissionSync: (permission: Permission) =>
              granted.includes(permission),
          },
        },
        { provide: NotificationService, useValue: { showSuccess } },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            queryFilter: createRpcQueryFilter,
            templates: {
              delete: {
                mutationOptions: () => ({ mutationFn: deleteTemplate }),
              },
              findOne: { queryKey: ({ id }: { id: string }) => findOneKey(id) },
            },
          },
        },
      ],
    }).compileComponents();
    appRef = TestBed.inject(ApplicationRef);
    overlay = TestBed.inject(OverlayContainer).getContainerElement();
    navigate = vi
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
  });

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    queryClient.clear();
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('shows the delete button only with the delete permission', async () => {
    await create([]);
    expect(buttons(root)).toHaveLength(0);
  });

  it('offers a labelled delete button to people who may delete templates', async () => {
    await create(['templates:delete']);
    expect(button(root, 'Delete template').disabled).toBe(false);
  });

  it('names the template and what goes with it before deleting', async () => {
    await create(['templates:delete']);
    button(root, 'Delete template').click();
    await settle(() =>
      expect(overlay.textContent).toContain('Delete template "City tour"?'),
    );
    expect(overlay.textContent).toContain(
      "The template and its sign-up choices, questions and add-ons will be removed. This can't be undone.",
    );
    expect(deleteTemplate).not.toHaveBeenCalled();
  });

  it('leaves for the template list first, then drops the template and refreshes the list', async () => {
    await create(['templates:delete']);
    queryClient.setQueryData(findOneKey('template-1'), { id: 'template-1' });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    let cachedDuringNavigation: unknown;
    navigate.mockImplementation(async () => {
      cachedDuringNavigation = queryClient.getQueryData(
        findOneKey('template-1'),
      );
      return true;
    });

    await confirm();
    await settle(() =>
      expect(TestBed.inject(MatDialog).openDialogs).toHaveLength(0),
    );

    expect(deleteTemplate.mock.calls[0]?.[0]).toEqual({ id: 'template-1' });
    expect(navigate).toHaveBeenCalledWith(['/templates']);
    expect(cachedDuringNavigation).toEqual({ id: 'template-1' });
    expect(queryClient.getQueryData(findOneKey('template-1'))).toBeUndefined();
    expect(showSuccess).toHaveBeenCalledWith(
      'Template "City tour" was deleted',
    );
    expect(invalidate).toHaveBeenCalledWith(
      createRpcQueryFilter(['templates', 'groupedByCategory']),
      { throwOnError: true },
    );
  });

  it('still reports success when only the list refresh fails', async () => {
    await create(['templates:delete']);
    const invalidate = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockRejectedValue(new Error('list read failed'));

    await confirm();
    await settle(() =>
      expect(TestBed.inject(MatDialog).openDialogs).toHaveLength(0),
    );

    expect(invalidate).toHaveBeenCalled();
    expect(showSuccess).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(['/templates']);
  });

  it('keeps the dialog open with the reason when the server refuses', async () => {
    await create(['templates:delete']);
    const reason =
      "This template can't be deleted because events were created from it.";
    deleteTemplate.mockRejectedValue(
      new RpcBadRequestError({ message: reason, reason: 'templateInUse' }),
    );

    await confirm();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        reason,
      ),
    );

    expect(navigate).not.toHaveBeenCalled();
    expect(showSuccess).not.toHaveBeenCalled();
    expect(
      buttons(overlay).map((element) => element.textContent?.trim()),
    ).toEqual(['Close']);
  });
});
