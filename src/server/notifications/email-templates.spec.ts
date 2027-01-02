import { render } from '@react-email/render';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import type { RegistrationCancellationKind } from '../../shared/registration-cancellation';

import {
  type RegistrationCancellationActor,
  RegistrationCancelledEmail,
  RegistrationConfirmedEmail,
  RegistrationTransferredEmail,
} from './email-templates';

it('preserves links and text boundaries in both production Bun renderers', async () => {
  await promisify(execFile)(
    'bun',
    ['helpers/testing/email-renderers-bun-regression.ts'],
    {
      env: { ...process.env, NODE_ENV: 'production' },
      timeout: 10_000,
    },
  );
});

const renderCancellation = async (
  cancelledBy: RegistrationCancellationActor,
  refundOutcome: 'notStarted' | 'pending' = 'notStarted',
  cancellationKind: RegistrationCancellationKind = 'ticket',
) => {
  const email = RegistrationCancelledEmail({
    cancellationKind,
    cancelledBy,
    eventTitle: 'City tour',
    eventUrl: 'https://example.org/events/event-1',
    refundOutcome,
    tenantName: 'Example Section',
  });
  const [html, text] = await Promise.all([
    render(email),
    render(email, { plainText: true }),
  ]);

  return { html, text };
};

describe('RegistrationCancelledEmail', () => {
  it('keeps participant and organizer copy distinct', async () => {
    const [participant, organizer] = await Promise.all([
      renderCancellation('participant'),
      renderCancellation('organizer'),
    ]);

    expect(participant.text).toContain(
      'You cancelled your ticket for City tour.',
    );
    expect(participant.html).toContain('Ticket cancelled');
    expect(participant.html).toContain(
      'You cancelled your ticket for City tour.',
    );
    expect(organizer.text).toContain(
      'An organizer cancelled your ticket for City tour.',
    );
  });

  it('truthfully attributes a platform cancellation without exposing an internal role', async () => {
    const platformAdministrator = await renderCancellation(
      'platformAdministrator',
    );

    expect(platformAdministrator.text).toContain(
      'Evorto cancelled your ticket for City tour.',
    );
    expect(platformAdministrator.html).toContain(
      'Evorto cancelled your ticket for City tour.',
    );
    expect(platformAdministrator.text).not.toContain('An organizer cancelled');
    expect(platformAdministrator.text).not.toContain('platform administrator');
  });

  it('explains a post-payment cancellation and pending refund in plain language', async () => {
    const eligibilityChanged = await renderCancellation(
      'eligibilityChangedAfterPayment',
      'pending',
    );

    for (const output of [eligibilityChanged.html, eligibilityChanged.text]) {
      expect(output).toContain(
        'Your sign-up for City tour could not be completed',
      );
      expect(output).toContain(
        'the event or your access to it changed after you paid',
      );
      expect(output).toContain(
        'A refund to your original payment method is in progress',
      );
      expect(output).toContain('Open Profile → Events to follow it');
      expect(output).toContain('check the event or contact the organizer');
      expect(output).not.toContain('An organizer cancelled');
      expect(output).not.toContain('registration option');
      expect(output).not.toMatch(/\bregistration\b/iu);
      expect(output).not.toContain('roles changed');
      expect(output).not.toContain('queued for refund');
      expect(output).not.toContain('transactional');
    }
  });

  it('states explicitly when no refund was started', async () => {
    const cancellation = await renderCancellation('organizer', 'notStarted');

    for (const output of [cancellation.html, cancellation.text]) {
      expect(output).toContain('No refund was started for this cancellation.');
      expect(output).not.toContain('refund is in progress');
      expect(output).not.toContain('transactional');
    }
  });

  it.each([
    ['application', 'Application withdrawn', 'withdrew your application'],
    ['pendingSignUp', 'Sign-up cancelled', 'cancelled your pending sign-up'],
    ['waitlist', 'Waitlist place removed', 'removed you from the waitlist'],
  ] as const)(
    'describes a %s without calling it a ticket',
    async (kind, title, body) => {
      const email = await renderCancellation('organizer', 'notStarted', kind);

      expect(email.text.toLowerCase()).toContain(title.toLowerCase());
      expect(email.text).toContain(body);
      expect(email.text).not.toContain('your ticket');
    },
  );
});

describe('organizer assignment emails', () => {
  const renderBoth = async (
    email: ReturnType<typeof RegistrationConfirmedEmail>,
  ) => {
    const [html, text] = await Promise.all([
      render(email),
      render(email, { plainText: true }),
    ]);
    return { html, text };
  };

  it('tells an added person they joined the organizer team and what to do if they cannot make it', async () => {
    const { html, text } = await renderBoth(
      RegistrationConfirmedEmail({
        eventTitle: 'City tour',
        organizerAssignment: true,
        tenantName: 'Example Section',
        ticketUrl: 'https://example.org/events/event-1',
      }),
    );

    for (const output of [html, text]) {
      expect(output).toContain('You were added as an organizer for City tour.');
      expect(output).toContain('contact Example Section');
      expect(output).not.toContain('ticket');
    }
    expect(html).toContain('You&#x27;re on the organizer team');
    expect(text.toLowerCase()).toContain("you're on the organizer team");
    expect(html).toContain('Open the event in Evorto');
    expect(html).toContain('https://example.org/events/event-1');
  });

  it('keeps the ticket confirmation unchanged without the organizer flag', async () => {
    const { text } = await renderBoth(
      RegistrationConfirmedEmail({
        eventTitle: 'City tour',
        tenantName: 'Example Section',
        ticketUrl: 'https://example.org/events/event-1',
      }),
    );

    expect(text.toLowerCase()).toContain('ticket confirmed');
    expect(text).toContain('Your ticket for City tour is confirmed.');
    expect(text).not.toContain('organizer');
  });

  it('says the person was removed from the team and mentions refunds only for a sign-up with a payment', async () => {
    const render_ = (
      refundOutcome: 'notStarted' | 'pending',
      hadPayment = false,
    ) => {
      const email = RegistrationCancelledEmail({
        cancellationKind: 'ticket',
        cancelledBy: 'organizer',
        eventTitle: 'City tour',
        eventUrl: 'https://example.org/events/event-1',
        organizerRemoval: { hadPayment },
        refundOutcome,
        tenantName: 'Example Section',
      });
      return Promise.all([render(email), render(email, { plainText: true })]);
    };

    const [html, text] = await render_('notStarted');
    for (const output of [html, text]) {
      expect(output.toLowerCase()).toContain('removed from the organizer team');
      expect(output).toContain(
        'You were removed from the organizer team for City tour.',
      );
      expect(output).not.toContain('refund');
      expect(output).not.toContain('ticket');
    }
    const [, pendingText] = await render_('pending', true);
    expect(pendingText).toContain('A refund to your original payment method');
    const [, paidText] = await render_('notStarted', true);
    expect(paidText).toContain('No refund was started for this cancellation.');
    expect(paidText).toContain(
      'You were removed from the organizer team for City tour.',
    );
  });

  it('leaves every other cancellation byte-identical without the removal flag', async () => {
    const withFlagOff = RegistrationCancelledEmail({
      cancellationKind: 'ticket',
      cancelledBy: 'organizer',
      eventTitle: 'City tour',
      eventUrl: 'https://example.org/events/event-1',
      refundOutcome: 'notStarted',
      tenantName: 'Example Section',
    });
    const { html: unflagged } = await renderCancellation('organizer');
    expect(await render(withFlagOff)).toBe(unflagged);
  });
});

describe('RegistrationTransferredEmail refund outcome', () => {
  it.each(['pending', 'notStarted'] as const)(
    'states the previous holder refund outcome %s without promising a new holder refund',
    async (refundOutcome) => {
      for (const recipientRole of ['previousOwner', 'newOwner'] as const) {
        const email = RegistrationTransferredEmail({
          eventTitle: 'City tour',
          eventUrl: 'https://example.org/events/event-1',
          recipientRole,
          refundOutcome,
          tenantName: 'Example Section',
        });
        const outputs = await Promise.all([
          render(email),
          render(email, { plainText: true }),
        ]);
        for (const output of outputs) {
          if (recipientRole === 'previousOwner') {
            expect(output).toContain(
              refundOutcome === 'pending'
                ? 'A refund to your original payment method is in progress.'
                : 'No refund was started for this transfer.',
            );
            expect(output).not.toContain(
              refundOutcome === 'pending'
                ? 'No refund was started for this transfer.'
                : 'A refund to your original payment method is in progress.',
            );
          } else {
            expect(output).not.toContain(
              'A refund to your original payment method is in progress.',
            );
            expect(output).not.toContain(
              'No refund was started for this transfer.',
            );
            expect(output).toContain('Sign in to Evorto');
          }
        }
      }
    },
  );
});
