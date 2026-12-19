import '@angular/compiler';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { ContactLinksComponent } from './contact-links.component';

describe('ContactLinksComponent', () => {
  let fixture: ComponentFixture<ContactLinksComponent> | undefined;

  const render = async (inputs: {
    compact?: boolean;
    email?: null | string;
    name: string;
    phoneNumber?: null | string;
  }): Promise<HTMLElement> => {
    await TestBed.configureTestingModule({
      imports: [ContactLinksComponent],
    }).compileComponents();
    const created = TestBed.createComponent(ContactLinksComponent);
    fixture = created;
    for (const [key, value] of Object.entries(inputs)) {
      created.componentRef.setInput(key, value);
    }
    created.detectChanges();
    const root: unknown = created.nativeElement;
    if (!(root instanceof HTMLElement)) throw new Error('Expected DOM');
    return root;
  };
  const links = (root: HTMLElement) =>
    [...root.querySelectorAll('a')].map((link) => ({
      href: link.getAttribute('href'),
      label: link.getAttribute('aria-label'),
      rel: link.getAttribute('rel'),
      target: link.getAttribute('target'),
      text: link.textContent.trim(),
    }));

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    TestBed.resetTestingModule();
  });

  it('offers email, WhatsApp and the readable number as text links', async () => {
    const root = await render({
      email: 'ada@example.org',
      name: 'Ada Lovelace',
      phoneNumber: '+447700900123',
    });
    expect(links(root)).toEqual([
      {
        href: 'mailto:ada@example.org',
        label: 'Email Ada Lovelace',
        rel: null,
        target: null,
        text: 'Email',
      },
      {
        href: 'https://wa.me/447700900123',
        label: 'Message Ada Lovelace on WhatsApp',
        rel: 'noopener noreferrer',
        target: '_blank',
        text: 'WhatsApp',
      },
      {
        href: 'tel:+447700900123',
        label: 'Call Ada Lovelace at +447700900123',
        rel: null,
        target: null,
        text: '+447700900123',
      },
    ]);
  });

  it.each([false, true])(
    'encodes the recipient once with compact=%s',
    async (compact) => {
      const email = 'ada?team#1%23@example.test';
      const root = await render({ compact, email, name: 'Ada' });
      expect(links(root).map(({ href }) => href)).toEqual([
        'mailto:ada%3Fteam%231%2523@example.test',
      ]);
    },
  );

  it('shows icon-only links with the same accessible names when compact', async () => {
    const root = await render({
      compact: true,
      email: 'ada@example.org',
      name: 'Ada Lovelace',
      phoneNumber: '+447700900123',
    });
    expect(links(root).map(({ label, text }) => ({ label, text }))).toEqual([
      { label: 'Email Ada Lovelace', text: '' },
      { label: 'Message Ada Lovelace on WhatsApp', text: '' },
      { label: 'Call Ada Lovelace at +447700900123', text: '' },
    ]);
  });

  it('leaves out contact options that do not exist', async () => {
    const emailOnly = await render({
      email: 'ada@example.org',
      name: 'Ada Lovelace',
    });
    expect(links(emailOnly).map(({ label }) => label)).toEqual([
      'Email Ada Lovelace',
    ]);
    fixture?.destroy();
    TestBed.resetTestingModule();
    const phoneOnly = await render({
      compact: true,
      name: 'Ada Lovelace',
      phoneNumber: '+447700900123',
    });
    expect(links(phoneOnly).map(({ label }) => label)).toEqual([
      'Message Ada Lovelace on WhatsApp',
      'Call Ada Lovelace at +447700900123',
    ]);
  });

  it('renders nothing without any contact detail', async () => {
    const root = await render({ name: 'Ada Lovelace' });
    expect(root.querySelectorAll('a')).toHaveLength(0);
    expect(root.textContent.trim()).toBe('');
  });
});
