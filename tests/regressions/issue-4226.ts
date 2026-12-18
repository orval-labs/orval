import type * as zod from 'zod';

import type {
  WidgetDetails,
  WidgetDetailsOutput,
} from '../generated/fetch/issue-4226/model';
import type { GetWidgetResponse as GetWidgetResponseMini } from '../generated/zod/issue-4226-mini/endpoints';
import type {
  GetShapesResponseItem,
  GetWidgetResponse,
} from '../generated/zod/issue-4226/endpoints';

// `namingConvention.properties` renames keys through a transform: the schema
// input keeps the spec's (wire) keys and the output carries the converted
// names (#4226).
type WidgetIn = zod.input<typeof GetWidgetResponse>;
type WidgetOut = zod.output<typeof GetWidgetResponse>;

// The input keeps the wire keys.
({
  widget_id: 'w1',
  display_name: 'Widget',
  tag_list: [{ tag_name: 'a' }],
}) satisfies WidgetIn;
const out: WidgetOut = {
  widgetId: 'w1',
  displayName: 'Widget',
  tagList: [{ tagName: 'a' }],
  pagingOptions: { pageSize: 20 },
  class: 'x',
};
// @ts-expect-error the output no longer has the wire key
'w1' satisfies WidgetOut['widget_id'];

// The Zod Mini schema has the same output.
out satisfies zod.output<typeof GetWidgetResponseMini>;

// Optional keys stay optional in the output.
({ widgetId: 'w1', displayName: 'Widget' }) satisfies WidgetOut;

// Each discriminated union branch is renamed too.
({
  shapeType: 'circle',
  radiusPx: 1,
}) satisfies zod.output<typeof GetShapesResponseItem>;

// The fetch client sends the wire-shaped input and returns the output.
({
  widget_id: 'w1',
  display_name: 'Widget',
  owner_id: 'o1',
}) satisfies WidgetDetails;
({
  widgetId: 'w1',
  displayName: 'Widget',
  ownerId: 'o1',
}) satisfies WidgetDetailsOutput;
