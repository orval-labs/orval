import {
  getEndpointA,
  getEndpointB,
  getEndpointC,
  getEndpointD,
  getEndpointE,
} from '../generated/default/regressions/dup-tag/dup-tag';

[
  getEndpointA,
  getEndpointB,
  getEndpointC,
  getEndpointD,
  getEndpointE,
] satisfies ((...args: never[]) => unknown)[];
