import {
  createMetadataKey,
  MAX,
  metadata,
  MIN,
  type PathKind,
  type SchemaPath,
  type SchemaPathRules,
} from '@angular/forms/signals';

// Expose limits from custom validators to the native input and its step buttons.
export function numberFieldBounds<
  TValue extends '' | null | number,
  TPathKind extends PathKind,
>(
  field: SchemaPath<TValue, SchemaPathRules.Supported, TPathKind>,
  minimum: NoInfer<number & TValue>,
  maximum?: NoInfer<number & TValue>,
): void {
  const minimumKey = createMetadataKey<NonNullable<TValue> | undefined>();
  metadata(field, minimumKey, () => minimum);
  metadata(field, MIN, () => minimumKey);
  if (maximum !== undefined) {
    const maximumKey = createMetadataKey<NonNullable<TValue> | undefined>();
    metadata(field, maximumKey, () => maximum);
    metadata(field, MAX, () => maximumKey);
  }
}
