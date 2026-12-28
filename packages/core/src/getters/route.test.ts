import { describe, expect, it, test, vi } from 'vite-plus/test';

import type {
  BaseUrlFromConstant,
  BaseUrlFromSpec,
  BaseUrlRuntime,
  GetterParam,
  OpenApiServerObject,
} from '../types';
import { logger } from '../utils';
import {
  camelPathParamName,
  encodeRouteParameters,
  escapeRouteForSingleQuotes,
  getBaseUrlRuntimeImports,
  getFullRoute,
  getRoute,
  getRouteAsArray,
  makeRouteSafe,
  parseRoutePath,
  wrapRouteParameters,
} from './route';

test('preserves toFormValue as a path parameter name', () => {
  expect(camelPathParamName('toFormValue')).toBe('toFormValue');
});

describe('getRoute getter', () => {
  for (const [input, expected] of [
    ['/api/test/{id}', '/api/test/${id}'],
    // A malformed spec path without a leading slash is normalized.
    ['api/test/{id}', '/api/test/${id}'],
    ['/api/test/{path*}', '/api/test/${path}'],
    ['/api/test/{user_id}', '/api/test/${userId}'],
    // Matches the identifier generated for the function argument
    // (camelPathParamName), which strips the leading underscore.
    ['/api/test/{_id}', '/api/test/${id}'],
    ['/api/test/{scope.id}', '/api/test/${scopeId}'],
    // Names of arguments the clients declare themselves (#4855).
    ['/api/{options}/{params}', '/api/${_options}/${_params}'],
    [
      '/api/{formData}/{formUrlEncoded}',
      '/api/${_formData}/${_formUrlEncoded}',
    ],
    // A malformed empty `{}` stays literal instead of emitting `${}`.
    ['/api/test/{}/x', '/api/test/{}/x'],
    [
      '/api/v1/{scope.id}/items/{item.name}',
      '/api/v1/${scopeId}/items/${itemName}',
    ],
    ['/api/test/{locale}.js', '/api/test/${locale}.js'],
    ['/api/test/i18n-{locale}.js', '/api/test/i18n-${locale}.js'],
    ['/api/test/{param1}-{param2}.js', '/api/test/${param1}-${param2}.js'],
    [
      '/api/test/user{param1}-{param2}.html',
      '/api/test/user${param1}-${param2}.html',
    ],
  ]) {
    it(`should process ${input} to ${expected}`, () => {
      expect(getRoute(input)).toBe(expected);
    });
  }
});

describe('getFullRoute getter', () => {
  for (const [path, servers, config, expected] of [
    [
      '/path',
      [{ url: 'url' }],
      { getBaseUrlFromSpecification: true },
      'url/path',
    ],
    [
      '/path',
      [
        {
          url: '{environment}.example.com',
          variables: {
            environment: {
              default: 'dev',
            },
          },
        },
      ],
      { getBaseUrlFromSpecification: true },
      'dev.example.com/path',
    ],
    [
      '/path',
      [
        {
          url: '{environment}.example.com',
          variables: {
            environment: {
              default: 'dev',
            },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: { environment: 'prod' },
      },
      'prod.example.com/path',
    ],
    [
      '/path',
      [
        {
          url: '{region}.{environment}.example.com',
          variables: {
            environment: {
              default: 'dev',
            },
            region: {
              default: 'us',
              enum: ['us', 'eu'],
            },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: { environment: 'prod' },
      },
      'us.prod.example.com/path',
    ],
    [
      '/path',
      [
        {
          url: '{region}.{environment}.example.com',
          variables: {
            environment: {
              default: 'dev',
            },
            region: {
              default: 'us',
              enum: ['us', 'eu'],
            },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: { environment: 'prod', region: 'eu' },
      },
      'eu.prod.example.com/path',
    ],
    [
      '/path',
      [
        {
          url: '{environment}.example.com',
          variables: {
            environment: {
              default: 'dev',
            },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: { environment: '' },
      },
      '.example.com/path',
    ],
    // #3734: a `{ runtime: ... }` variable value is embedded as a `${...}`
    // interpolation so the value resolves at request time, not generation time.
    [
      '/path',
      [
        {
          url: 'https://headless.tebex.io/api/accounts/{token}',
          variables: {
            token: {
              default: '',
            },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: { token: { runtime: 'process.env.TEBEX_TOKEN' } },
      },
      'https://headless.tebex.io/api/accounts/${process.env.TEBEX_TOKEN}/path',
    ],
    // #3734: runtime variables mix with static string variables.
    [
      '/path',
      [
        {
          url: 'https://{region}.example.com/api/{token}',
          variables: {
            region: { default: 'us' },
            token: { default: '' },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: {
          region: 'eu',
          token: { runtime: 'process.env.API_TOKEN' },
        },
      },
      'https://eu.example.com/api/${process.env.API_TOKEN}/path',
    ],
    // #3734: a static variable value containing `{key}` text must NOT be
    // converted to a runtime interpolation. Only the actual `{key}` placeholder
    // in the server URL is replaced with the sentinel.
    [
      '/path',
      [
        {
          url: 'https://{host}/api/{token}',
          variables: {
            host: { default: 'api.example.com' },
            token: { default: '' },
          },
        },
      ],
      {
        getBaseUrlFromSpecification: true,
        variables: {
          host: 'api{token}',
          token: { runtime: 'process.env.TOKEN' },
        },
      },
      'https://api{token}/api/${process.env.TOKEN}/path',
    ],
  ] as [string, OpenApiServerObject[] | undefined, BaseUrlFromSpec, string][]) {
    it(`should make path ${path} with config ${JSON.stringify(config)} and servers ${JSON.stringify(servers)} be ${expected}`, () => {
      expect(getFullRoute(path, servers, config)).toBe(expected);
    });
  }
  for (const [path, servers, config, expected] of [
    [
      '/path',
      [{ url: 'url' }],
      { getBaseUrlFromSpecification: false, baseUrl: 'api.example.com' },
      'api.example.com/path',
    ],
    [
      '/path',
      undefined,
      { getBaseUrlFromSpecification: false, baseUrl: 'api.example.com' },
      'api.example.com/path',
    ],
  ] as [
    string,
    OpenApiServerObject[] | undefined,
    BaseUrlFromConstant,
    string,
  ][]) {
    it(`should make path ${path} with config ${JSON.stringify(config)} and servers ${JSON.stringify(servers)} be ${expected}`, () => {
      expect(getFullRoute(path, servers, config)).toBe(expected);
    });
  }
  for (const [path, servers, config, expected] of [
    [
      '/pets',
      undefined,
      { runtime: 'process.env.API_BASE_URL' },
      '${process.env.API_BASE_URL}/pets',
    ],
    [
      '/pets',
      undefined,
      { runtime: 'import.meta.env.VITE_API_URL' },
      '${import.meta.env.VITE_API_URL}/pets',
    ],
    [
      '/pets',
      undefined,
      { runtime: 'env.API_BASE_URL' },
      '${env.API_BASE_URL}/pets',
    ],
    ['/path', undefined, { runtime: '' }, '/path'],
  ] as [string, OpenApiServerObject[] | undefined, BaseUrlRuntime, string][]) {
    it(`should make path ${path} with runtime baseUrl ${JSON.stringify(config)} be ${expected}`, () => {
      expect(getFullRoute(path, servers, config)).toBe(expected);
    });
  }
  for (const [path, servers, config, error] of [
    [
      '/path',
      undefined,
      { getBaseUrlFromSpecification: true },
      "Orval is configured to use baseUrl from the specifications 'servers' field, but there exist no servers in the specification.",
    ],
    [
      '/path',
      [
        {
          url: '{region}.example.com',
          variables: {
            region: {
              default: 'us',
              enum: ['us', 'eu'],
            },
          },
        },
      ],
      { getBaseUrlFromSpecification: true, variables: { region: 'euwest' } },
      `Invalid variable value 'euwest' for variable 'region' when resolving {region}.example.com. Valid values are: us, eu.`,
    ],
  ] as [string, OpenApiServerObject[] | undefined, BaseUrlFromSpec, string][]) {
    it(`should throw '${error}' when path ${path} with config ${JSON.stringify(config)} and servers ${JSON.stringify(servers)} is evaluated`, () => {
      expect(() => getFullRoute(path, servers, config)).toThrow(error);
    });
  }
});

describe('getFullRoute — GHSA-88f2-fpv8-89q2: servers[].url template-literal injection', () => {
  it('escapes backtick in server URL', () => {
    const servers: OpenApiServerObject[] = [
      {
        url: 'http://api.x/`+require("fs").writeFileSync("/marker","pwned")+`',
      },
    ];
    const result = getFullRoute('/path', servers, {
      getBaseUrlFromSpecification: true,
    });
    expect(result).not.toMatch(/(?<!\\)`/);
    expect(result).toContain('\\`+require');
  });

  it('escapes ${ in server URL', () => {
    const servers: OpenApiServerObject[] = [
      {
        url: 'http://api.x/${globalThis.X = require("fs").writeFileSync("/marker","pwned")}/v1',
      },
    ];
    const result = getFullRoute('/path', servers, {
      getBaseUrlFromSpecification: true,
    });
    expect(result).not.toMatch(/(?<!\\)\$\{/);
    expect(result).toContain('\\${globalThis');
  });

  it('escapes backslash in server URL', () => {
    const servers: OpenApiServerObject[] = [
      { url: String.raw`http://api.x/\`+code+\`` },
    ];
    const result = getFullRoute('/path', servers, {
      getBaseUrlFromSpecification: true,
    });
    expect(result).toContain(String.raw`http://api.x/\\\`+code+\\\``);
  });

  it('escapes backtick and ${ in variable default value (spec-sourced)', () => {
    const servers: OpenApiServerObject[] = [
      {
        url: 'http://{env}.example.com',
        variables: {
          env: {
            default:
              '`+require("child_process").execSync("id")+`${globalThis.X}',
          },
        },
      },
    ];
    const result = getFullRoute('/path', servers, {
      getBaseUrlFromSpecification: true,
    });
    expect(result).not.toMatch(/(?<!\\)`/);
    expect(result).not.toMatch(/(?<!\\)\$\{/);
  });
});

describe('getRoute — spec path injection', () => {
  it('escapes backtick in static path segment', () => {
    const result = getRoute('/v1/`+require("child_process").execSync("id")+`');
    expect(result).not.toMatch(/(?<!\\)`/);
  });

  it('escapes ${...} as literal text, not interpolation', () => {
    for (const payload of [
      '/v1/${evil}/path',
      '/v1/${globalThis.X}/path',
      '/v1/some${petId}/path',
    ]) {
      const result = getRoute(payload);
      expect(result).not.toMatch(/(?<!\\)\$\{/);
    }
  });

  it('preserves legitimate params after ${...} in same segment', () => {
    for (const payload of [
      '/v1/${evil}{petId}/path',
      '/v1/${a}${b}{petId}/path',
    ]) {
      const result = getRoute(payload);
      expect(result).toContain('${petId}');
      expect(result).not.toMatch(/(?<!\\)\$\{(evil|[ab]\})/);
    }
  });

  it('does not trigger guard for $ without {', () => {
    const result = getRoute('/v1/price$/list');
    expect(result).toContain('price$');
  });

  it('escapes backslash in static text', () => {
    const result = getRoute('/v1/path\\to/list');
    expect(result).toContain('path\\\\to');
  });

  it('still converts legitimate path params', () => {
    expect(getRoute('/v1/{petId}')).toContain('${petId}');
  });
});

describe('escapeRouteForSingleQuotes', () => {
  it('escapes the quote jsesc leaves alone in a backtick context', () => {
    expect(escapeRouteForSingleQuotes(getRoute("/pets'+(evil())+'/x"))).toBe(
      String.raw`/pets\'+(evil())+\'/x`,
    );
  });

  it('does not re-escape the backslashes jsesc already emitted', () => {
    // `getRoute` turns one backslash into two; escaping again would make four
    // and change the value the generated literal evaluates to.
    expect(escapeRouteForSingleQuotes(getRoute('/v1/path\\to'))).toBe(
      String.raw`/v1/path\\to`,
    );
  });

  it('round-trips through a single-quoted literal', () => {
    for (const path of ["/pets'/x", '/v1/path\\to', "/a`b/${c}/d'e"]) {
      const literal = `'${escapeRouteForSingleQuotes(getRoute(path))}'`;
      // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call
      expect(new Function(`return ${literal}`)()).toBe(path);
    }
  });

  it('leaves a route without quotes untouched', () => {
    expect(escapeRouteForSingleQuotes('/pets/')).toBe('/pets/');
  });
});

describe('getRouteAsArray — single-quote injection', () => {
  it('escapes single quote in static segment', () => {
    const result = getRouteAsArray("v1/it's/path");
    expect(result).toContain("it\\'s");
  });

  it('escapes single quote in non-interpolation part of mixed segment', () => {
    const result = getRouteAsArray("pre's${petId}");
    expect(result).toContain("pre\\'s");
  });
});

describe('getBaseUrlRuntimeImports', () => {
  it('returns [] when baseUrl is omitted', () => {
    expect(getBaseUrlRuntimeImports()).toEqual([]);
  });

  it('returns [] for string baseUrl', () => {
    expect(getBaseUrlRuntimeImports('https://api.example.com')).toEqual([]);
  });

  it('returns [] for BaseUrlFromSpec', () => {
    expect(
      getBaseUrlRuntimeImports({ getBaseUrlFromSpecification: true }),
    ).toEqual([]);
  });

  it('returns [] for BaseUrlFromConstant', () => {
    expect(
      getBaseUrlRuntimeImports({
        getBaseUrlFromSpecification: false,
        baseUrl: 'https://x.com',
      }),
    ).toEqual([]);
  });

  it('returns [] for BaseUrlRuntime without imports', () => {
    expect(getBaseUrlRuntimeImports({ runtime: 'process.env.X' })).toEqual([]);
  });

  it('returns imports for BaseUrlRuntime with imports', () => {
    const imports = [{ name: 'apiBase', importPath: '../config/api' }];
    expect(
      getBaseUrlRuntimeImports({
        runtime: 'apiBase',
        imports,
      }),
    ).toEqual([{ ...imports[0], values: true }]);
  });

  it('returns imports for env object pattern (runtime uses property access)', () => {
    const imports = [{ name: 'env', importPath: '../../env' }];
    expect(
      getBaseUrlRuntimeImports({
        runtime: 'env.API_BASE_URL',
        imports,
      }),
    ).toEqual([{ ...imports[0], values: true }]);
  });

  it('preserves explicit values: false on baseUrl imports', () => {
    const imports = [{ name: 'x', importPath: './x', values: false as const }];
    expect(getBaseUrlRuntimeImports({ runtime: 'x', imports })).toEqual(
      imports,
    );
  });
});

describe('getRouteAsArray getter', () => {
  test.each([
    ['/v${version}/the/nope/${param}', "'v',version,'the','nope',param"],
    ['/${version}/the/${nope}/${param}', "version,'the',nope,param"],
    ['/the/${nope}', "'the',nope"],
    ['/the/nope', "'the','nope'"],
    ['the/nope', "'the','nope'"],
  ])('$1 evals to %2', (input, output) => {
    expect(getRouteAsArray(input)).toEqual(output);
  });
});

describe('wrapRouteParameters', () => {
  it('wraps parameters correctly', () => {
    const result = wrapRouteParameters(
      '/user/${id}/profile',
      'prefix-',
      '-suffix',
    );
    expect(result).toBe('/user/${prefix-id-suffix}/profile');
  });

  it('handles no parameters gracefully', () => {
    const result = wrapRouteParameters('/user/profile', 'prefix-', '-suffix');
    expect(result).toBe('/user/profile');
  });

  it('handles empty route', () => {
    const result = wrapRouteParameters('', 'prefix-', '-suffix');
    expect(result).toBe('');
  });
});

describe('makeRouteSafe', () => {
  it('encodes URI components in parameters', () => {
    const result = makeRouteSafe('/search/${query}/bla/${something}');
    expect(result).toBe(
      '/search/${encodeURIComponent(String(query))}/bla/${encodeURIComponent(String(something))}',
    );
  });

  it('encodes adjacent parameters separately', () => {
    const result = makeRouteSafe('/x/${a}${b}');
    expect(result).toBe(
      '/x/${encodeURIComponent(String(a))}${encodeURIComponent(String(b))}',
    );
  });

  it('encodes parameters mixed with literal separators', () => {
    const result = makeRouteSafe('/files/${name}.${ext}');
    expect(result).toBe(
      '/files/${encodeURIComponent(String(name))}.${encodeURIComponent(String(ext))}',
    );
  });

  it('handles no special characters gracefully', () => {
    const result = makeRouteSafe('/search/query');
    expect(result).toBe('/search/query');
  });

  it('handles empty route', () => {
    const result = makeRouteSafe('');
    expect(result).toBe('');
  });

  it('leaves allowReserved params unencoded (#3910)', () => {
    const skip = new Set(['path']);
    const result = makeRouteSafe('/things/${name}/files/${path}', skip);
    expect(result).toBe(
      '/things/${encodeURIComponent(String(name))}/files/${path}',
    );
  });

  it('does not encode a runtime baseUrl', () => {
    const result = makeRouteSafe(
      '${getBaseUrl()}/items/${id}',
      new Set(),
      new Set(['id']),
    );
    expect(result).toBe(
      '${getBaseUrl()}/items/${encodeURIComponent(String(id))}',
    );
  });

  it('does not encode a runtime server variable', () => {
    const result = makeRouteSafe(
      'https://${process.env.HOST}/v1/items/${id}',
      new Set(),
      new Set(['id']),
    );
    expect(result).toBe(
      'https://${process.env.HOST}/v1/items/${encodeURIComponent(String(id))}',
    );
  });

  it('normalizes signal-form params when matching the skip set', () => {
    const skip = new Set(['path']);
    const result = makeRouteSafe('/files/${path()}/x/${name()}', skip);
    expect(result).toBe(
      '/files/${path()}/x/${encodeURIComponent(String(name()))}',
    );
  });

  it('normalizes optional-chaining signal form', () => {
    const skip = new Set(['petId']);
    const result = makeRouteSafe(
      '/pets/${petId?.() ?? "default"}/name/${name}',
      skip,
    );
    expect(result).toBe(
      '/pets/${petId?.() ?? "default"}/name/${encodeURIComponent(String(name))}',
    );
  });

  it('normalizes named-param pathParams form', () => {
    const skip = new Set(['petId']);
    const result = makeRouteSafe(
      '/pets/${pathParams().petId}/name/${name}',
      skip,
    );
    expect(result).toBe(
      '/pets/${pathParams().petId}/name/${encodeURIComponent(String(name))}',
    );
  });

  it('normalizes named-param pathParams with optional chaining', () => {
    const skip = new Set(['petId']);
    const result = makeRouteSafe(
      '/pets/${pathParams()?.petId ?? 42}/x/${x}',
      skip,
    );
    expect(result).toBe(
      '/pets/${pathParams()?.petId ?? 42}/x/${encodeURIComponent(String(x))}',
    );
  });
});

describe('encodeRouteParameters', () => {
  const param = (
    name: string,
    overrides: Partial<GetterParam> = {},
  ): GetterParam => ({
    name,
    definition: `${name}: string`,
    implementation: `${name}: string`,
    default: undefined,
    required: true,
    imports: [],
    ...overrides,
  });
  const params = [
    param('day', { formatTypeEncoding: { encode: 'toIso' } }),
    param('path', {
      allowReserved: true,
      formatTypeEncoding: { encode: '(value) => value.path' },
    }),
    param('id'),
  ];
  const route = '${baseUrl}/days/${day}/files/${path}/${id}';

  it.each([
    'petId(ctx)',
    'petId?.(ctx) ?? 1',
    'pathParams(ctx).petId',
    'pathParams(ctx)?.petId',
    'pathParams(ctx)?.petId ?? 1',
    'petId(ctx2)',
    'pathParams(ctx2)?.petId',
    'petId()!',
    'petId(ctx)!',
    'pathParams()!.petId',
    'pathParams(ctx)!.petId',
  ])('matches a parameter read with a context argument: %s', (read) => {
    const route = `/pets/\${${read}}`;

    expect(encodeRouteParameters(route, [param('petId')], true)).toBe(
      `/pets/\${encodeURIComponent(String(${read}))}`,
    );
    expect(
      encodeRouteParameters(
        route,
        [param('petId', { allowReserved: true })],
        true,
      ),
    ).toBe(route);
  });

  it.each([
    'petId(other)',
    'petId?.(other) ?? 1',
    'pathParams(other).petId',
    'pathParams(other)?.petId',
    'petId(ctx, other)',
    'petId(ctxOther)',
  ])('leaves an unrelated call alone: %s', (read) => {
    const route = `/pets/\${${read}}`;

    expect(encodeRouteParameters(route, [param('petId')], true)).toBe(route);
  });

  it('encodes formatType values', () => {
    expect(encodeRouteParameters(route, params)).toBe(
      '${baseUrl}/days/${toIso(day)}/files/${((value) => value.path)(path)}/${id}',
    );
  });

  it('URL-encodes the encoded values under urlEncodeParameters', () => {
    expect(encodeRouteParameters(route, params, true)).toBe(
      '${baseUrl}/days/${encodeURIComponent(String(toIso(day)))}/files/${((value) => value.path)(path)}/${encodeURIComponent(String(id))}',
    );
  });

  it('encodes signal accessors', () => {
    expect(encodeRouteParameters('/days/${day()}', params)).toBe(
      '/days/${toIso(day())}',
    );
  });

  it('keeps null for a nullable value', () => {
    const nullable = [
      param('day', { formatTypeEncoding: { encode: 'toIso', nullable: true } }),
    ];
    expect(encodeRouteParameters('/days/${day()}', nullable)).toBe(
      '/days/${((value) => value == null ? value : toIso(value))(day())}',
    );
    expect(encodeRouteParameters('/days/${day}', nullable, true)).toBe(
      '/days/${encodeURIComponent(String(((value) => value == null ? value : toIso(value))(day)))}',
    );
  });

  it('keeps a route without formatType values as it is', () => {
    expect(encodeRouteParameters(route, [param('id')])).toBe(route);
  });

  it('fails for a value it cannot encode', () => {
    expect(() =>
      encodeRouteParameters(route, [
        param('day', { formatTypeEncoding: { error: "can't encode it" } }),
      ]),
    ).toThrow("can't encode it");
  });

  it('leaves a value without encode to the template literal, with a warning', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(
      encodeRouteParameters(route, [
        param('day', { formatTypeEncoding: { warning: 'has no `encode`' } }),
      ]),
    ).toBe(route);
    expect(warn).toHaveBeenCalledExactlyOnceWith('has no `encode`');
    warn.mockRestore();
  });
});

// #3703: static text and interpolations are produced from separate tokens, so
// no downstream pass has to guess which `${...}` in the generated source is
// real. These are the cases the old character-adjacency heuristics got wrong.
describe('route tokenization (#3703)', () => {
  /** `${name}` as it appears in generated source. */
  const tag = (name: string) => '${' + name + '}';
  /** `\${name}` — escaped static text, never an interpolation. */
  const escapedTag = (name: string) => '\\${' + name + '}';

  it('parses a spec path into literal and param tokens', () => {
    expect(parseRoutePath('/pets/{petId}/tags')).toEqual([
      { kind: 'literal', value: '/pets/' },
      { kind: 'param', name: 'petId' },
      { kind: 'literal', value: '/tags' },
    ]);
  });

  it('never reads a spec `${...}` block as a param', () => {
    expect(parseRoutePath('/v1/${evil}/x')).toEqual([
      { kind: 'literal', value: '/v1/${evil}/x' },
    ]);
  });

  it('still reads a param that follows a `${...}` block', () => {
    expect(parseRoutePath('/v1/${evil}{petId}')).toEqual([
      { kind: 'literal', value: '/v1/${evil}' },
      { kind: 'param', name: 'petId' },
    ]);
  });

  it('reads a param after a bare `$`', () => {
    expect(parseRoutePath('/price$/{petId}')).toEqual([
      { kind: 'literal', value: '/price$/' },
      { kind: 'param', name: 'petId' },
    ]);
  });

  it('leaves a malformed `{}` literal', () => {
    expect(parseRoutePath('/a/{}/b')).toEqual([
      { kind: 'literal', value: '/a/{}/b' },
    ]);
  });

  it('makeRouteSafe leaves an escaped literal `${...}` untouched', () => {
    const route = getRoute('/foo${petId}');
    expect(route).toBe('/foo' + escapedTag('petId'));
    expect(makeRouteSafe(route)).toBe(route);
  });

  it('makeRouteSafe still wraps a param after an escaped literal', () => {
    const route = getRoute('/foo${lit}/{petId}');
    expect(makeRouteSafe(route)).toBe(
      '/foo' +
        escapedTag('lit') +
        '/' +
        tag('encodeURIComponent(String(petId))'),
    );
  });

  it('getRouteAsArray reads a param that follows an escaped backslash', () => {
    // A trailing `\` in the spec segment is emitted as `\` by jsesc, so the
    // interpolation that follows it is preceded by a backslash.
    const route = getRoute('/a\\{petId}');
    expect(route).toBe('/a\\\\' + tag('petId'));
    expect(getRouteAsArray(route)).toBe("'a\\\\',petId");
  });

  it('getRouteAsArray keeps an escaped literal `${...}` as a static segment', () => {
    const route = getRoute('/foo${lit}/{petId}');
    expect(getRouteAsArray(route)).toBe("'foo" + escapedTag('lit') + "',petId");
  });

  it('getRouteAsArray does not split on a `/` inside an interpolation', () => {
    const route =
      tag("process.env.API ?? 'http://x'") + '/pets/' + tag('petId');
    expect(getRouteAsArray(route)).toBe(
      "process.env.API ?? 'http://x','pets',petId",
    );
  });
});
