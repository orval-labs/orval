import {
  type ClosedConstantSelection,
  ClosedConstantSelectionValue,
} from '../generated/default/regressions-oas31/model/closedConstantSelection';
import type { ClosedPropertySelection } from '../generated/default/regressions-oas31/model/closedPropertySelection';

const byFlag: ClosedPropertySelection = { enabled: false };
const byId: ClosedPropertySelection = { externalId: 'external' };
const byLabel: ClosedPropertySelection = { label: null };
const byAll: ClosedPropertySelection = { ...byFlag, ...byId, ...byLabel };
// null is accepted.
null satisfies ClosedPropertySelection;

byAll.enabled = true;
// @ts-expect-error - multiple properties still preserve readonly externalId.
byAll.externalId = 'other';

// @ts-expect-error - the object branch must contain at least one key.
({}) satisfies ClosedPropertySelection;
// @ts-expect-error - undefined does not satisfy the boolean property.
({ enabled: undefined }) satisfies ClosedPropertySelection;

[
  ClosedConstantSelectionValue,
  { enabled: false },
  { items: ClosedConstantSelectionValue.items },
] satisfies ClosedConstantSelection[];
// @ts-expect-error - all-const objects still require a property.
({}) satisfies ClosedConstantSelection;
// @ts-expect-error - the key must still match its declared const value.
({ enabled: true }) satisfies ClosedConstantSelection;
