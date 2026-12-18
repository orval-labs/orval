import type { Tag as NativeEnumTag } from '../generated/default/openapi-3.0-nullable-ref-enum-native-enums/model';
import { QueryOrderBy as NativeEnumQueryOrderBy } from '../generated/default/openapi-3.0-nullable-ref-enum-native-enums/model';
import type {
  ChartTemplateParameter,
  Query,
  StoryAvailableBenchmarksData,
  Tag,
} from '../generated/default/openapi-3.0-nullable-ref-enum/model';
import { QueryOrderBy } from '../generated/default/openapi-3.0-nullable-ref-enum/model';

// A nullable ref may be null or left out.
({ group: null }) satisfies Tag;
({}) satisfies Tag;
// Each nullable property accepts null.
({
  parent_group: null,
  retired_label: null,
  retired_on: null,
  visibility: null,
}) satisfies Tag;
// A nullable enum still accepts its values.
({ visibility: 'public' }) satisfies Tag;
// The same holds for native enums, parameters and dates.
({ visibility: null }) satisfies NativeEnumTag;
({ default: null }) satisfies ChartTemplateParameter;
({ default_date: null }) satisfies StoryAvailableBenchmarksData;
// The nullable properties of a query accept null.
({
  benchmark_config: null,
  order_by: null,
}) satisfies Query;
// The enum values are strings, also for native enums.
({ order_by: QueryOrderBy.name }) satisfies Query;
Object.values(QueryOrderBy) satisfies string[];
Object.values(NativeEnumQueryOrderBy) satisfies string[];
