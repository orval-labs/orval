import { randomUUID } from 'node:crypto';

// Markers are found again by searching the generated source, which also holds
// text of the OpenAPI document. The random id keeps a document from containing
// a marker, which would move its text out of a string and into code
// (GHSA-h49h-475h-c9c5).
const MARKER_ID = randomUUID();

/**
 * Creates a comment that marks a place in the generated source until the
 * module is assembled. Every marker has to be removed before the output is
 * written, since the id differs between runs.
 */
export const createMarker = (name: string) =>
  `/* orval:${name} ${MARKER_ID} */`;
