import '@angular/compiler';
import type { RoleLookupRecord } from '@shared/rpc-contracts/app-rpcs/roles.rpcs';

import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { form } from '@angular/forms/signals';
import { APP_RPC_CLIENT } from '@app/core/effect-rpc-angular-client';
import { createTestRpcQueryOptions } from '@app/testing/rpc-query-test-options';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import {
  onlineManager,
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { firstValueFrom, ReplaySubject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  RegistrationOptionDetailsForm,
  type RegistrationOptionDetailsFormModel,
} from './registration-option-details-form';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RegistrationOptionDetailsForm],
  selector: 'app-registration-option-details-test-host',
  template: `<app-registration-option-details-form [details]="details" />`,
})
class DetailsTestHost {
  readonly model = signal<RegistrationOptionDetailsFormModel>({
    description: '<p>Bring a picnic blanket.</p>',
    organizingRegistration: false,
    registeredDescription: '<p>Meet at the north gate.</p>',
    roleIds: [],
  });
  readonly details = form(this.model);
}

describe('RegistrationOptionDetailsForm', () => {
  let fixture: ComponentFixture<DetailsTestHost>;

  const textField = (name: string): string => {
    const element: HTMLElement = fixture.nativeElement;
    const field = [...element.querySelectorAll('fieldset')].find(
      (candidate) =>
        candidate.querySelector('legend')?.textContent?.trim() === name,
    );
    if (!field) throw new Error(`Expected the "${name}" field`);
    return (field.textContent ?? '').replaceAll(/\s+/g, ' ');
  };

  let queryClient: QueryClient;
  const roleOptions = createTestRpcQueryOptions({
    overrides: { enabled: false },
    pathSegments: ['roles', 'findMany'],
    queryFn: async () => [],
  });
  const loadRoles = (roles: RoleLookupRecord[]) => {
    queryClient.setQueryData(roleOptions.queryKey, roles);
  };
  const role = (id: string, defaultUserRole: boolean): RoleLookupRecord => ({
    defaultOrganizerRole: !defaultUserRole,
    defaultUserRole,
    id,
    name: id,
    sectionAdminRole: false,
  });
  const visitorHint = 'Visitors can read this too.';
  const unavailable = 'Visitor access could not be checked.';
  const beforeText = () => textField('Details shown before sign-up');

  beforeEach(() => {
    queryClient = new QueryClient();
    TestBed.configureTestingModule({
      imports: [DetailsTestHost],
      providers: [
        provideTanStackQuery(queryClient),
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            roles: { findMany: { queryOptions: () => roleOptions } },
          },
        },
      ],
    });
    fixture = TestBed.createComponent(DetailsTestHost);
    fixture.detectChanges();
  });

  const expectHint = async (hint: null | string) => {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(beforeText().includes(visitorHint)).toBe(hint === visitorHint);
      expect(beforeText().includes(unavailable)).toBe(hint === unavailable);
    });
  };

  const startLookup = () => {
    const response = new ReplaySubject<RoleLookupRecord[]>(1);
    const result = queryClient.fetchQuery({
      queryFn: () => firstValueFrom(response),
      queryKey: roleOptions.queryKey,
      retry: false,
    });
    return { response, result };
  };

  it('distinguishes an unavailable lookup from loading and denial without losing edits', async () => {
    await expectHint(unavailable);
    const lookup = startLookup();
    await expectHint(null);
    const denied = new RpcForbiddenError({ message: 'Role lookup denied' });
    lookup.response.error(denied);
    await expect(lookup.result).rejects.toBe(denied);
    await expectHint(unavailable);
    const choice = fixture.componentInstance.details;
    choice.description().value.set('Unsaved directions');
    choice.roleIds().value.set(['other']);
    const retry = startLookup();
    await expectHint(null);
    retry.response.next([role('other', true)]);
    await retry.result;
    await expectHint(visitorHint);
    expect(choice.description().value()).toBe('Unsaved directions');
    expect(choice.roleIds().value()).toEqual(['other']);
  });

  it('suppresses cached access and old errors during refresh, then uses current unsaved roles', async () => {
    loadRoles([role('first', true)]);
    await expectHint(visitorHint);
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      const refresh = startLookup();
      await expectHint(unavailable);
      onlineManager.setOnline(true);
      await expectHint(null);
      refresh.response.error(new Error('Offline'));
      await expect(refresh.result).rejects.toThrow('Offline');
      await expectHint(unavailable);
      const roles = fixture.componentInstance.details.roleIds().value;
      roles.set(['other']);
      const retry = startLookup();
      await expectHint(null);
      retry.response.next([role('first', true)]);
      await retry.result;
      expect(roles()).toEqual(['other']);
      roles.set(['first']);
      await expectHint(visitorHint);
      roles.set(['other']);
      await expectHint(null);
    } finally {
      onlineManager.setOnline(wasOnline);
    }
  });

  it('updates visitor access from unsaved roles, including any matching default', async () => {
    expect(beforeText()).not.toContain(visitorHint);
    loadRoles([
      role('first', true),
      role('other', false),
      role('second', true),
    ]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(beforeText()).toContain(visitorHint);
    });
    const choice = fixture.componentInstance.details;
    choice.organizingRegistration().value.set(true);
    const selections: [string[], boolean][] = [
      [['other'], false],
      [['other', 'second'], true],
      [['other'], false],
      [[], true],
      [['first'], true],
    ];
    for (const [ids, visible] of selections) {
      choice.roleIds().value.set(ids);
      fixture.detectChanges();
      expect(beforeText().includes(visitorHint)).toBe(visible);
      expect(textField('Details shown after sign-up')).not.toContain(
        visitorHint,
      );
    }
  });

  it('withholds the visitor hint for unrestricted choices without default user roles', async () => {
    loadRoles([role('first', true)]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(beforeText()).toContain(visitorHint);
    });
    loadRoles([role('organizers', false)]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(beforeText()).not.toContain(visitorHint);
    });
  });

  it('shows each text next to who can read it', () => {
    const before = textField('Details shown before sign-up');
    expect(before).toContain('Bring a picnic blanket.');
    expect(before).toContain(
      'Visible to people who can use this sign-up choice.',
    );
    expect(before).not.toContain('Meet at the north gate.');

    const after = textField('Details shown after sign-up');
    expect(after).toContain('Meet at the north gate.');
    expect(after).toContain(
      'Visible only to people whose sign-up for this choice is confirmed.',
    );
  });

  it('follows the choice when it becomes an organizer choice', () => {
    fixture.componentInstance.details.organizingRegistration().value.set(true);
    fixture.detectChanges();

    expect(textField('Details shown before sign-up')).toContain(
      'Visible to people who can use this organizer choice.',
    );
  });
});
