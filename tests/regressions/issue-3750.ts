import type { ItemDetail } from '../generated/default/issue-3750/model/itemDetail';
import type { NestedNullableItemDetail } from '../generated/default/issue-3750/model/nestedNullableItemDetail';
import type { NullableItemDetail } from '../generated/default/issue-3750/model/nullableItemDetail';
import type { RefNullableItemDetail } from '../generated/default/issue-3750/model/refNullableItemDetail';

declare const item: ItemDetail;

// Both properties are required strings.
item.id satisfies string;
item.name satisfies string;

// The constraint-only allOf member makes both parent properties required.
// @ts-expect-error - id must not silently become optional.
({ name: 'name' }) satisfies ItemDetail;

// @ts-expect-error - name must not silently become optional.
({ id: 'id' }) satisfies ItemDetail;

declare const nullableItem: NullableItemDetail;

if (nullableItem !== null) {
  nullableItem.id satisfies string;
}

// The non-null object allOf member removes the parent's null branch and still
// requires id on the surviving object type.
// @ts-expect-error - id must not silently become optional.
({}) satisfies NullableItemDetail;

declare const nestedNullableItem: NestedNullableItemDetail;

if (nestedNullableItem !== null) {
  nestedNullableItem.id satisfies string;
}

// A non-null object constraint nested behind a component ref removes the
// parent's null branch before the required overlay is applied.
// @ts-expect-error - id must not silently become optional.
({}) satisfies NestedNullableItemDetail;

// The referenced wrapper propagates null outside its own allOf intersection.
// This declaration also guards against generating a Pick key constrained by
// `never`, which makes the generated model fail TypeScript compilation.
null satisfies RefNullableItemDetail;
// An item with id is accepted.
({ id: 'id' }) satisfies RefNullableItemDetail;

// @ts-expect-error - id remains required on the non-null branch.
({}) satisfies RefNullableItemDetail;
