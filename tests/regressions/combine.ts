import type { CanonicalNullableOneOfItem } from '../generated/default/regressions-oas31/model/canonicalNullableOneOfItem';
import type { CanonicalNullableOneOfSiblingItem } from '../generated/default/regressions-oas31/model/canonicalNullableOneOfSiblingItem';
import type { InlineNullableAnyOfItem } from '../generated/default/regressions-oas31/model/inlineNullableAnyOfItem';
import type { AllEnumSiblingItem } from '../generated/default/regressions/model/allEnumSiblingItem';
import type { DirectScalarUnionItem } from '../generated/default/regressions/model/directScalarUnionItem';
import type { EnumUnionItem } from '../generated/default/regressions/model/enumUnionItem';
import type { NestedComposedUnionItem } from '../generated/default/regressions/model/nestedComposedUnionItem';
import type { NestedUnionItem } from '../generated/default/regressions/model/nestedUnionItem';
import type { NullableAllOfMemberItem } from '../generated/default/regressions/model/nullableAllOfMemberItem';
import type { NullableParentItem } from '../generated/default/regressions/model/nullableParentItem';
import type { RefMemberUnionItem } from '../generated/default/regressions/model/refMemberUnionItem';
import type { RequiredAnyOfSearch } from '../generated/default/regressions/model/requiredAnyOfSearch';
import type { ScalarItem } from '../generated/default/regressions/model/scalarItem';
import type { SiblingEnumItem } from '../generated/default/regressions/model/siblingEnumItem';
import type { UnionItem } from '../generated/default/regressions/model/unionItem';

// An item with id is accepted.
({ id: 'id' }) satisfies UnionItem;

// A top-level property on an anyOf/oneOf schema is intersected into every
// emitted branch and must remain required through a nested allOf reference.
// @ts-expect-error - id must not silently become optional.
({}) satisfies UnionItem;

// Properties attached to a scalar schema do not make its emitted type an
// object. Reaching one through allOf must not produce an invalid Pick key.
'value' satisfies ScalarItem;

// A nested nullable union member cannot guarantee the parent's property keys
// in `keyof`, so its required override must stay on the compile-safe path.
export type NestedUnionItemCompileCheck = NestedUnionItem;

// An item with id is accepted.
({ id: 'id' }) satisfies NestedComposedUnionItem;

// A nested explicit union is grouped before the parent's properties are
// intersected, so every surviving branch must still require id.
// @ts-expect-error - id must not silently become optional.
({}) satisfies NestedComposedUnionItem;

// An item with id is accepted.
({ id: 'id' }) satisfies DirectScalarUnionItem;

// A direct non-null scalar member is intersected with the parent's properties
// and does not add a separate scalar branch to the referenced wrapper.
// @ts-expect-error - id must not silently become optional.
({}) satisfies DirectScalarUnionItem;

// An item with id is accepted.
({ id: 'id' }) satisfies RefMemberUnionItem;

// Nullability on a referenced anyOf member stays inside its intersection with
// the parent's properties and is not propagated to the wrapper alias.
// @ts-expect-error - id must not silently become optional.
({}) satisfies RefMemberUnionItem;

// All-enum compositions emit the parent's properties as a separate union
// branch, so required-key handling must stay on the compile-safe Extract path.
export type EnumUnionItemCompileCheck = EnumUnionItem;

export type SiblingEnumItemCompileCheck = SiblingEnumItem;

export type CanonicalNullableOneOfItemCompileCheck = CanonicalNullableOneOfItem;

// An item with id is accepted.
({
  id: 'id',
  left: 'value',
}) satisfies CanonicalNullableOneOfSiblingItem;

// The nullable oneOf shortcut drops only the schema's own properties. Keys
// supplied by a sibling allOf member remain required in the intersection.
// @ts-expect-error - id must not silently become optional.
({ left: 'value' }) satisfies CanonicalNullableOneOfSiblingItem;

export type AllEnumSiblingItemCompileCheck = AllEnumSiblingItem;

// An item with id is accepted.
({
  id: 'id',
  left: 'value',
}) satisfies InlineNullableAnyOfItem;

// Direct anyOf nullability stays inside an inline allOf member, where its
// intersection with the object base keeps id on every surviving branch.
// @ts-expect-error - id must not silently become optional.
({ left: 'value' }) satisfies InlineNullableAnyOfItem;

// An item with id is accepted.
({
  id: 'id',
  marker: 'value',
}) satisfies NullableAllOfMemberItem;

// The object sibling removes the nullable ref member's null branch from the
// allOf intersection, so keys from its object branch remain required.
// @ts-expect-error - id must not silently become optional.
({ marker: 'value' }) satisfies NullableAllOfMemberItem;

// An item with id is accepted.
({
  id: 'id',
  marker: 'value',
}) satisfies NullableParentItem;

// The parent's own object properties also remove the nullable allOf member's
// null branch, so keys from its object branch remain required.
// @ts-expect-error - id must not silently become optional.
({ marker: 'value' }) satisfies NullableParentItem;

const searchByEmail: RequiredAnyOfSearch = { email: 'guest@example.com' };
const searchByName: RequiredAnyOfSearch = {
  firstName: 'Ada',
  lastName: 'Lovelace',
};
const searchByEmailAndName: RequiredAnyOfSearch = {
  ...searchByEmail,
  ...searchByName,
};

// @ts-expect-error - at least one alternative must be satisfied.
({ page: 1 }) satisfies RequiredAnyOfSearch;
// @ts-expect-error - the name alternative requires both keys.
({ firstName: 'Ada' }) satisfies RequiredAnyOfSearch;
// @ts-expect-error - the email must be a string.
({ email: undefined }) satisfies RequiredAnyOfSearch;
// @ts-expect-error - matching both alternatives preserves readonly email.
searchByEmailAndName.email = 'another@example.com';
