import {
  createMetadataKey,
  MAX,
  metadata,
  type SchemaPath,
} from '@angular/forms/signals';
import { MAX_REGISTRATION_ADDON_QUANTITY } from '@shared/registration-quantity-limits';

export function addonMappingBounds(
  addOn: {
    maxQuantityPerUser: SchemaPath<number>;
    totalAvailableQuantity: SchemaPath<number>;
  },
  mapping: {
    includedQuantity: SchemaPath<number>;
    optionalPurchaseQuantity: SchemaPath<number>;
  },
) {
  const remaining = (stock: number, sibling: number) =>
    Math.max(
      0,
      Math.floor(
        Math.min(stock, MAX_REGISTRATION_ADDON_QUANTITY) - Math.max(0, sibling),
      ),
    );

  const includedMax = metadata(
    mapping.includedQuantity,
    createMetadataKey<number | undefined>(),
    ({ valueOf }) =>
      remaining(
        valueOf(addOn.totalAvailableQuantity),
        valueOf(mapping.optionalPurchaseQuantity),
      ),
  );
  metadata(mapping.includedQuantity, MAX, () => includedMax);

  const optionalMax = metadata(
    mapping.optionalPurchaseQuantity,
    createMetadataKey<number | undefined>(),
    ({ valueOf }) =>
      Math.min(
        Math.max(0, Math.floor(valueOf(addOn.maxQuantityPerUser))),
        remaining(
          valueOf(addOn.totalAvailableQuantity),
          valueOf(mapping.includedQuantity),
        ),
      ),
  );
  metadata(mapping.optionalPurchaseQuantity, MAX, () => optionalMax);
}
