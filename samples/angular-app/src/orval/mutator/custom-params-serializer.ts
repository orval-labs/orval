import type { HttpParams } from '@angular/common/http';

type AngularHttpParams =
  | HttpParams
  | Record<
      string,
      string | number | boolean | readonly (string | number | boolean)[]
    >
  | undefined;

type AngularHttpParamInput = Record<
  string,
  | string
  | number
  | boolean
  | bigint
  | null
  | readonly (string | number | boolean | bigint)[]
>;

const toHttpParam = (value: string | number | boolean | bigint) =>
  typeof value === 'bigint' ? String(value) : value;

export default function (params: AngularHttpParamInput): AngularHttpParams {
  const serialized: Record<
    string,
    string | number | boolean | readonly (string | number | boolean)[]
  > = {};

  for (const [key, value] of Object.entries(params)) {
    if (value === null) {
      continue;
    }
    serialized[key] =
      typeof value === 'object' ? value.map(toHttpParam) : toHttpParam(value);
  }

  return serialized;
}
