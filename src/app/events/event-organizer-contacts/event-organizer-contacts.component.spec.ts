import '@angular/compiler';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { createRpcQueryOptions } from '@heddendorp/effect-angular-query';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import { EventOrganizerContactsComponent } from './event-organizer-contacts.component';

type Client = ReturnType<typeof AppRpc.injectClient>;
type Organizers = Awaited<ReturnType<OrganizersQuery>>;
type OrganizersOptions = ReturnType<
  Client['eventContacts']['organizers']['queryOptions']
>;
type OrganizersQuery = Extract<
  NonNullable<OrganizersOptions['queryFn']>,
  (...args: never[]) => unknown
>;

describe('EventOrganizerContactsComponent', () => {
  let fixture: ComponentFixture<EventOrganizerContactsComponent> | undefined;
  let queryClient: QueryClient | undefined;

  const render = async (
    findOrganizers: ReturnType<typeof vi.fn<OrganizersQuery>>,
  ): Promise<HTMLElement> => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await TestBed.configureTestingModule({
      imports: [EventOrganizerContactsComponent],
      providers: [
        provideTanStackQuery(queryClient),
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: {
              organizers: {
                queryOptions: (): OrganizersOptions =>
                  createRpcQueryOptions({
                    keyPrefix: 'rpc',
                    pathSegments: ['eventContacts', 'organizers'],
                    queryFn: findOrganizers,
                    type: 'query',
                  }),
              },
            },
          },
        },
      ],
    }).compileComponents();
    const created = TestBed.createComponent(EventOrganizerContactsComponent);
    fixture = created;
    created.componentRef.setInput('eventId', 'event-1');
    created.detectChanges();
    const root: unknown = created.nativeElement;
    if (!(root instanceof HTMLElement)) throw new Error('Expected DOM');
    return root;
  };
  const settle = async (root: HTMLElement, expected: () => boolean) => {
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(expected()).toBe(true);
    });
    return root;
  };
  const organizers: Organizers = [
    {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phoneNumber: '+447700900123',
    },
    {
      firstName: 'Grace',
      lastName: 'Hopper',
      phoneNumber: null,
    },
  ];

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    TestBed.resetTestingModule();
    queryClient?.clear();
    queryClient = undefined;
  });

  it('lists organizers and links only those who share a number', async () => {
    const root = await render(
      vi.fn<OrganizersQuery>().mockResolvedValue(organizers),
    );
    await settle(root, () => root.querySelector('li') !== null);
    expect(root.querySelector('h3')?.textContent.trim()).toBe('Organizers');
    const items = [...root.querySelectorAll('li')];
    expect(
      items.map((item) => item.querySelector('span')?.textContent.trim()),
    ).toEqual(['Ada Lovelace', 'Grace Hopper']);
    expect(
      [...(items[0]?.querySelectorAll('a') ?? [])].map((link) =>
        link.getAttribute('aria-label'),
      ),
    ).toEqual([
      'Message Ada Lovelace on WhatsApp',
      'Call Ada Lovelace at +447700900123',
    ]);
    expect(items[1]?.querySelectorAll('a')).toHaveLength(0);
  });

  it('keeps separate rows for identical names with different sharing choices', async () => {
    const name = { firstName: 'Ada', lastName: 'Crew' };
    const root = await render(
      vi.fn<OrganizersQuery>().mockResolvedValue([
        { ...name, phoneNumber: null },
        { ...name, phoneNumber: '+447700900123' },
      ]),
    );
    await settle(root, () => root.querySelectorAll('li').length === 2);
    const rows = [...root.querySelectorAll('li')];
    expect(
      rows.map((row) => row.querySelector('span')?.textContent.trim()),
    ).toEqual(['Ada Crew', 'Ada Crew']);
    expect(rows[0]?.querySelector('a')).toBeNull();
    expect(
      rows[1]?.querySelector('a[href="tel:+447700900123"]'),
    ).not.toBeNull();
  });

  it('does not keep numbers cached after the page is left', async () => {
    const root = await render(
      vi.fn<OrganizersQuery>().mockResolvedValue(organizers),
    );
    await settle(root, () => root.querySelector('li') !== null);
    expect(queryClient?.getQueryCache().getAll()[0]?.gcTime).toBe(0);
  });

  it('renders nothing when the event has no organizers', async () => {
    const find = vi.fn<OrganizersQuery>().mockResolvedValue([]);
    const root = await render(find);
    await settle(root, () => find.mock.calls.length > 0);
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root.querySelector('[role="status"]')).toBeNull();
    });
    expect(root.textContent.trim()).toBe('');
  });

  it('says it is loading while the organizers are fetched', async () => {
    const root = await render(
      vi.fn<OrganizersQuery>().mockImplementation(
        () =>
          new Promise<Organizers>(() => {
            // Never settles: the loading state stays visible.
          }),
      ),
    );
    expect(root.querySelector('[role="status"]')?.textContent.trim()).toBe(
      'Loading organizers…',
    );
  });

  it('reports a failure and recovers on retry without showing old data', async () => {
    const find = vi
      .fn<OrganizersQuery>()
      .mockRejectedValueOnce(new RpcForbiddenError({ message: 'No access' }))
      .mockResolvedValueOnce(organizers);
    const root = await render(find);
    await settle(root, () => root.querySelector('[role="alert"]') !== null);
    expect(root.querySelector('[role="alert"]')?.textContent.trim()).toBe(
      'Organizer contacts could not be loaded.',
    );
    expect(root.querySelector('li')).toBeNull();
    const retry = [...root.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === 'Try again',
    );
    if (!retry) throw new Error('Expected a Try again button');
    retry.click();
    await settle(root, () => root.querySelector('li') !== null);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(find).toHaveBeenCalledTimes(2);
  });
});
