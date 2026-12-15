import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationService } from '../../core/notification.service';
import { EventShareButtonComponent } from './event-share-button.component';

describe('EventShareButtonComponent', () => {
  const copy = vi.fn<Clipboard['copy']>();
  const share = vi.fn<(data: ShareData) => Promise<void>>();
  const showError = vi.fn<NotificationService['showError']>();
  const showSuccess = vi.fn<NotificationService['showSuccess']>();
  const url = new URL('/events/event-1', document.baseURI).toString();

  beforeEach(() => {
    copy.mockReset().mockReturnValue(true);
    share.mockReset().mockResolvedValue(undefined);
    showError.mockReset();
    showSuccess.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: Clipboard, useValue: { copy } },
        { provide: NotificationService, useValue: { showError, showSuccess } },
      ],
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
  });

  const supportWebShare = () =>
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: share,
    });

  const selectShare = async () => {
    const fixture = TestBed.createComponent(EventShareButtonComponent);
    fixture.componentRef.setInput('event', { id: 'event-1', title: 'Picnic' });
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const button = root.querySelector('button');
    expect(button?.textContent?.trim()).toBe('Share');
    expect(button?.disabled).toBe(false);
    button?.click();
    await fixture.whenStable();
  };

  it('opens the share menu with the event title and link', async () => {
    supportWebShare();
    await selectShare();
    expect(share).toHaveBeenCalledExactlyOnceWith({ title: 'Picnic', url });
    expect(copy).not.toHaveBeenCalled();
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it('does nothing more when the share menu is closed', async () => {
    supportWebShare();
    share.mockRejectedValue(new DOMException('Closed', 'AbortError'));
    await selectShare();
    expect(copy).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  it('copies the link when the share menu cannot open', async () => {
    supportWebShare();
    share.mockRejectedValue(new DOMException('Blocked', 'NotAllowedError'));
    await selectShare();
    await vi.waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith(url));
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith('Link copied');
  });

  it('copies the link when the browser has no share menu', async () => {
    await selectShare();
    expect(copy).toHaveBeenCalledExactlyOnceWith(url);
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith('Link copied');
  });

  it('says so when the link cannot be copied', async () => {
    copy.mockReturnValue(false);
    await selectShare();
    expect(showSuccess).not.toHaveBeenCalled();
    expect(showError).toHaveBeenCalledOnce();
  });
});
