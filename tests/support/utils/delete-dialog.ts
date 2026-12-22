import type { Locator } from '@playwright/test';

import { expect } from '@playwright/test';

// Exercise both exits before confirming the guarded deletion.
export const confirmDeleteWithKeyboard = async (
  trigger: Locator,
  dialog: Locator,
  confirmLabel: string,
  menuItem?: Locator,
) => {
  const keyboard = trigger.page().keyboard;
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  const open = async () => {
    await keyboard.press('Enter');
    if (menuItem) await menuItem.press('Enter');
    await expect(cancel).toBeFocused();
  };
  await trigger.focus();
  for (const key of ['Enter', 'Escape']) {
    await open();
    await keyboard.press(key);
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  }

  await open();
  await keyboard.press('Tab');
  await expect(
    dialog.getByRole('button', { name: confirmLabel }),
  ).toBeFocused();
  await keyboard.press('Enter');
};
