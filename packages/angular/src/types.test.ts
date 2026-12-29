import { describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import {
  HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE,
  HTTP_CLIENT_OPTIONS_TEMPLATE,
  THIRD_PARAMETER_TEMPLATE,
} from './types';

/**
 * Extracts property names from a TypeScript interface string template.
 * Matches lines like `  propertyName?: ...`, `  propertyName: ...`,
 * or `  readonly propertyName?: ...`
 * Handles multi-line type definitions (e.g., params spanning multiple lines).
 */
const extractPropertyNames = (template: string): string[] => {
  const lines = template.split('\n');
  const props: string[] = [];

  for (const line of lines) {
    const match = /^\s+(?:readonly\s+)?(\w+)\??\s*:/.exec(line);
    if (match) {
      props.push(match[1]);
    }
  }

  return props;
};

describe('Angular API conformance', () => {
  describe('HTTP_CLIENT_OPTIONS_TEMPLATE', () => {
    /**
     * Canonical list of HttpClient method options from Angular's public API.
     *
     * Source: angular/angular golden API file
     * (goldens/public-api/common/http/index.api.md)
     * and packages/common/http/src/client.ts
     *
     * These are the properties that appear on Angular HttpClient method
     * option objects (GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS).
     *
     * Note: `observe` and `responseType` are overload discriminators in
     * Angular's API — they are handled by orval's code generation logic
     * (e.g., observe overloads) rather than being part of a unified
     * options interface. They are intentionally excluded.
     */
    const ANGULAR_HTTP_CLIENT_OPTIONS = [
      'headers',
      'context',
      'params',
      'reportProgress',
      'reportUploadProgress',
      'reportDownloadProgress',
      'withCredentials',
      'credentials',
      'keepalive',
      'priority',
      'cache',
      'mode',
      'redirect',
      'referrer',
      'integrity',
      'referrerPolicy',
      'transferCache',
      'timeout',
    ] as const;

    const templateProperties = extractPropertyNames(
      HTTP_CLIENT_OPTIONS_TEMPLATE,
    );

    it('contains all Angular HttpClient options', () => {
      for (const prop of ANGULAR_HTTP_CLIENT_OPTIONS) {
        expect(
          templateProperties,
          `Missing Angular HttpClient option: "${prop}". ` +
            `Angular added this property — update HTTP_CLIENT_OPTIONS_TEMPLATE in types.ts.`,
        ).toContain(prop);
      }
    });

    it('does not contain properties absent from Angular HttpClient', () => {
      for (const prop of templateProperties) {
        expect(
          ANGULAR_HTTP_CLIENT_OPTIONS as readonly string[],
          `Unknown property "${prop}" in HTTP_CLIENT_OPTIONS_TEMPLATE. ` +
            `This property is not in Angular HttpClient's public API — ` +
            `either Angular removed it or it was added incorrectly.`,
        ).toContain(prop);
      }
    });

    it('declares the interface as HttpClientOptions', () => {
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'interface HttpClientOptions',
      );
    });

    it('uses correct TypeScript types for each property', () => {
      // Verify a representative set of property types match Angular's API
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly headers?: HttpHeaders | Record<string, string | string[]>',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly context?: HttpContext',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly params?:\n        | HttpParams\n      | Record<string, string | number | boolean | Array<string | number | boolean>>',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly reportProgress?: boolean',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly withCredentials?: boolean',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly credentials?: RequestCredentials',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly keepalive?: boolean',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly priority?: RequestPriority',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly cache?: RequestCache',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly mode?: RequestMode',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly redirect?: RequestRedirect',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly referrer?: string',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly integrity?: string',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly referrerPolicy?: ReferrerPolicy',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly transferCache?: {includeHeaders?: string[]} | boolean',
      );
      expect(HTTP_CLIENT_OPTIONS_TEMPLATE).toContain(
        'readonly timeout?: number',
      );
    });

    it('marks all options as optional (?:)', () => {
      for (const prop of templateProperties) {
        const optionalPattern = new RegExp(String.raw`${prop}\?:`);
        expect(
          HTTP_CLIENT_OPTIONS_TEMPLATE,
          `Property "${prop}" should be optional (use ?: syntax)`,
        ).toMatch(optionalPattern);
      }
    });

    /**
     * Cross-reference with Angular's HttpResourceRequest interface.
     *
     * HttpResourceRequest (used by httpResource) shares the same
     * fetch-style network options as HttpClient methods. This test
     * ensures our template stays aligned with both APIs.
     */
    const ANGULAR_HTTP_RESOURCE_REQUEST_OPTIONS = [
      'cache',
      'context',
      'credentials',
      'headers',
      'integrity',
      'keepalive',
      'mode',
      'params',
      'priority',
      'redirect',
      'referrer',
      'referrerPolicy',
      'reportProgress',
      'timeout',
      'transferCache',
      'withCredentials',
    ] as const;

    it('covers all HttpResourceRequest network options', () => {
      for (const prop of ANGULAR_HTTP_RESOURCE_REQUEST_OPTIONS) {
        expect(
          templateProperties,
          `Missing HttpResourceRequest option: "${prop}". ` +
            `Our HttpClientOptions template should be a superset of HttpResourceRequest network options.`,
        ).toContain(prop);
      }
    });
  });

  describe('THIRD_PARAMETER_TEMPLATE', () => {
    it('infers options from a mutator with typed config and client arguments', () => {
      const usage = `
        export interface Parameters { url: string }
        declare function send<T>(config: Parameters, http: object, options?: { timeout: number }): T;
        declare function call(options?: ThirdParameter<typeof send>): void;
        call({ timeout: 100 });
        // @ts-expect-error timeout must be a number
        call({ timeout: '100' });
        declare function simple(config: Parameters, http: object): void;
        // @ts-expect-error no options argument
        const options: ThirdParameter<typeof simple> = {};
      `;
      expect(
        typeCheck(
          { 'mutator.ts': THIRD_PARAMETER_TEMPLATE + usage },
          { compilerOptions: { strict: true, lib: ['es2020'], types: [] } },
        ),
      ).toEqual([]);
    });
  });

  describe('HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE', () => {
    it('defines reusable observe helper types', () => {
      expect(HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE).toContain(
        'type HttpClientBodyOptions = HttpClientOptions & {',
      );
      expect(HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE).toContain(
        "readonly observe?: 'body'",
      );
      expect(HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE).toContain(
        "readonly observe: 'events'",
      );
      expect(HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE).toContain(
        "readonly observe: 'response'",
      );
      expect(HTTP_CLIENT_OBSERVE_OPTIONS_TEMPLATE).toContain(
        'type HttpClientObserveOptions = HttpClientOptions & {',
      );
    });
  });
});
