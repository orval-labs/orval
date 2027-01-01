import { stripComments } from '../schema-graph/inline-module';
import {
  type GeneratorImport,
  type GeneratorMutator,
  type GeneratorVerbOptions,
  GetterPropType,
  NamingConvention,
} from '../types';
import { groupBy, unique, uniqueWith } from '../utils';
import { compareNatural, conventionName } from '../utils';

interface GenerateImportsOptions {
  imports: readonly GeneratorImport[];
  namingConvention?: NamingConvention;
  importExtension?: string;
}

export function generateImports({
  imports,
  namingConvention = NamingConvention.CAMEL_CASE,
  importExtension = '',
}: GenerateImportsOptions) {
  if (imports.length === 0) {
    return '';
  }

  const normalized = uniqueWith(
    imports,
    (a, b) =>
      a.name === b.name &&
      a.default === b.default &&
      a.alias === b.alias &&
      a.values === b.values &&
      a.isConstant === b.isConstant &&
      a.namespaceImport === b.namespaceImport &&
      a.syntheticDefaultImport === b.syntheticDefaultImport &&
      a.importPath === b.importPath,
  ).map((imp) => ({
    ...imp,
    importPath:
      imp.importPath ??
      `./${conventionName(imp.name, namingConvention)}${importExtension}`,
  }));

  const grouped = groupBy(normalized, (imp) =>
    !imp.default &&
    !imp.namespaceImport &&
    !imp.syntheticDefaultImport &&
    !imp.values &&
    !imp.isConstant
      ? `aggregate|${imp.importPath}`
      : `single|${imp.importPath}|${imp.name}|${imp.alias ?? ''}|${String(
          imp.default,
        )}|${String(imp.namespaceImport)}|${String(imp.syntheticDefaultImport)}|${String(
          imp.values,
        )}|${String(imp.isConstant)}`,
  );

  return [...grouped]
    .toSorted(([a], [b]) => compareNatural(a, b))
    .map(([, group]) => {
      const sample = group[0];
      const canAggregate =
        !sample.default &&
        !sample.namespaceImport &&
        !sample.syntheticDefaultImport &&
        !sample.values &&
        !sample.isConstant;

      if (canAggregate) {
        const names = [
          ...new Set(
            group.map(
              ({ name, alias }) => `${name}${alias ? ` as ${alias}` : ''}`,
            ),
          ),
        ]
          .toSorted()
          .join(', ');

        return `import type { ${names} } from '${sample.importPath}';`;
      }

      const { name, values, alias, isConstant, importPath } = sample;
      const binding = sample.default
        ? (alias ?? name)
        : `{ ${name}${alias ? ` as ${alias}` : ''} }`;
      return `import ${!values && !isConstant ? 'type ' : ''}${binding} from '${importPath}';`;
    })
    .join('\n');
}

interface GenerateMutatorImportsOptions {
  mutators: GeneratorMutator[];
  implementation?: string;
  oneMore?: boolean;
  emittedValueImports?: Set<string>;
  emittedTypeImports?: Set<string>;
}

/**
 * The mutators whose name `implementation` references as an identifier, so a
 * file only imports the mutators its own code uses. Matching is by name: the
 * same name inside a comment or string literal also counts, which can only
 * keep an import, never drop one. Scans the source once.
 */
export function filterUsedMutators(
  mutators: GeneratorMutator[],
  implementation: string,
): GeneratorMutator[] {
  const referencedIdentifiers = getReferencedIdentifiers(implementation);

  return mutators.filter((mutator) =>
    referencedIdentifiers.has(mutator.localAlias ?? mutator.name),
  );
}

export function generateMutatorImports({
  mutators,
  implementation,
  oneMore,
  emittedValueImports = new Set<string>(),
  emittedTypeImports = new Set<string>(),
}: GenerateMutatorImportsOptions) {
  const usedMutators = implementation
    ? filterUsedMutators(mutators, implementation)
    : mutators;
  let imports = '';
  for (const mutator of usedMutators) {
    // Relative mutator paths are written relative to the output root, so in
    // tags-split mode (`oneMore`) they need an extra `../` to reach the file
    // from the deeper per-tag directory. Bare specifiers (e.g. `@scope/axios`)
    // and absolute paths do not depend on the importer's location and must be
    // left untouched.
    const isRelativeImport = mutator.path.startsWith('.');
    const path = `${oneMore && isRelativeImport ? '../' : ''}${mutator.path}`;
    const importDefault = mutator.default
      ? (mutator.localAlias ?? mutator.name)
      : `{ ${mutator.exportName ? `${mutator.exportName} as ${mutator.localAlias ?? mutator.name}` : `${mutator.name}${mutator.localAlias ? ` as ${mutator.localAlias}` : ''}`} }`;

    const valueImportLine = `import ${importDefault} from '${path}';\n`;
    if (!emittedValueImports.has(valueImportLine)) {
      emittedValueImports.add(valueImportLine);
      imports += valueImportLine;
    }

    if (implementation && (mutator.hasErrorType || mutator.bodyTypeName)) {
      let errorImportName = '';
      const targetErrorImportName = mutator.default
        ? `ErrorType as ${mutator.errorTypeName}`
        : mutator.errorTypeName;
      if (
        mutator.hasErrorType &&
        implementation.includes(mutator.errorTypeName) &&
        !emittedTypeImports.has(mutator.errorTypeName)
      ) {
        emittedTypeImports.add(mutator.errorTypeName);
        errorImportName = targetErrorImportName;
      }

      let bodyImportName = '';
      const targetBodyImportName = mutator.default
        ? `BodyType as ${mutator.bodyTypeName}`
        : mutator.bodyTypeName;
      if (
        mutator.bodyTypeName &&
        implementation.includes(mutator.bodyTypeName) &&
        !emittedTypeImports.has(mutator.bodyTypeName)
      ) {
        emittedTypeImports.add(mutator.bodyTypeName);
        bodyImportName = targetBodyImportName ?? '';
      }

      if (bodyImportName || errorImportName) {
        imports += `import type { ${errorImportName}${
          errorImportName && bodyImportName ? ' , ' : ''
        }${bodyImportName} } from '${path}';\n`;
      }
    }
  }

  return imports;
}

interface GenerateDependencyOptions {
  key: string;
  deps: readonly GeneratorImport[];
  dependency: string;
  projectName?: string;
  isAllowSyntheticDefaultImports: boolean;
  onlyTypes: boolean;
}

function generateDependency({
  deps,
  isAllowSyntheticDefaultImports,
  dependency,
  projectName,
  key,
  onlyTypes,
}: GenerateDependencyOptions) {
  // find default import if dependency either is not a synthetic import or synthetic imports are allowed
  const defaultDep = deps.find(
    (e) =>
      e.default &&
      (isAllowSyntheticDefaultImports || !e.syntheticDefaultImport),
  );

  // if default dependency could not be created, check for namespace import or a synthetic import that is not allowed
  const namespaceImportDep = defaultDep
    ? undefined
    : deps.find(
        (e) =>
          !!e.namespaceImport ||
          (!isAllowSyntheticDefaultImports && e.syntheticDefaultImport),
      );

  // find all named imports
  const depsString = unique(
    deps
      .filter(
        (e) => !e.default && !e.syntheticDefaultImport && !e.namespaceImport,
      )
      .map(({ name, alias }) => (alias ? `${name} as ${alias}` : name)),
  )
    .toSorted()
    .join(',\n  ');

  let importString = '';

  // generate namespace import string
  const namespaceImportString = namespaceImportDep
    ? `import * as ${namespaceImportDep.name} from '${dependency}';`
    : '';

  if (namespaceImportString) {
    if (deps.length === 1) {
      // only namespace import, return it directly
      return namespaceImportString;
    }
    importString += `${namespaceImportString}\n`;
  }

  // A default import binds whatever local name it is given, so an aliased
  // default is bound under its alias, the name the implementation uses. An
  // empty alias counts as none, as in `addDependencyFromIdentifiers`.
  const defaultBinding = defaultDep
    ? defaultDep.alias?.length
      ? defaultDep.alias
      : defaultDep.name
    : '';
  const from = `from '${dependency}${
    key !== 'default' && projectName ? `/${projectName}` : ''
  }';`;

  // `import type Foo, { Bar }` is a TypeScript error (TS1363): a type-only
  // import can name a default binding or named bindings, not both.
  if (onlyTypes && defaultDep && depsString) {
    return `${importString}import type ${defaultBinding} ${from}\nimport type {\n  ${depsString}\n} ${from}`;
  }

  importString += `import ${onlyTypes ? 'type ' : ''}${
    defaultDep ? `${defaultBinding}${depsString ? ',' : ''}` : ''
  }${depsString ? `{\n  ${depsString}\n}` : ''} ${from}`;

  return importString;
}

interface AddDependencyOptions {
  implementation: string;
  exports: readonly GeneratorImport[];
  dependency: string;
  projectName?: string;
  hasSchemaDir: boolean;
  isAllowSyntheticDefaultImports: boolean;
}

type AddDependencyFromIdentifiersOptions = Omit<
  AddDependencyOptions,
  'implementation'
> & {
  referencedIdentifiers: ReadonlySet<string>;
};

const IDENTIFIER_PATTERN = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;

/**
 * Whether the identifier starting at `start` is a member name — the `map` of
 * `value.map(...)` — rather than a reference to a binding in scope.
 *
 * A member name is never the import: an imported binding that the code really
 * uses has to appear bare somewhere (`map(...)`, `{ map }`, `Pet`), because a
 * name after a dot is a property of the object on its left. Reading one as a
 * reference kept imports alive that nothing used — the rxjs `map` that every
 * generated Angular `httpResource` file carried came from the `.map((item) =>`
 * in its own query-param serializer (#4143).
 *
 * `...spread` is not a member access even though a `.` sits in front of it, so
 * the third dot of a spread token does not count. Two dots are not enough to
 * recognize one: `1..map` is valid, where the first dot ends the numeric
 * literal `1.` and the second is the member access. Optional chaining
 * (`value?.map`) is a member access like any other.
 */
function isMemberName(source: string, start: number): boolean {
  let index = start - 1;

  while (index >= 0 && /\s/.test(source[index])) {
    index--;
  }

  if (index < 0 || source[index] !== '.') {
    return false;
  }

  const isSpread = source[index - 1] === '.' && source[index - 2] === '.';

  return !isSpread;
}

/** Identifiers `implementation` reads, member names after a dot excluded. */
export function getReferencedIdentifiers(implementation: string): Set<string> {
  const identifiers = new Set<string>();

  for (const match of implementation.matchAll(IDENTIFIER_PATTERN)) {
    /* oxlint-disable typescript/no-unnecessary-condition */
    if (
      match.index !== undefined &&
      !isMemberName(implementation, match.index)
    ) {
      identifiers.add(match[0]);
    }
    /* oxlint-enable typescript/no-unnecessary-condition */
  }

  return identifiers;
}

function addDependencyFromIdentifiers({
  referencedIdentifiers,
  exports,
  dependency,
  projectName,
  isAllowSyntheticDefaultImports,
}: AddDependencyFromIdentifiersOptions) {
  const toAdds = exports.filter((e) => {
    // An aliased import is rendered as `name as alias`, so the alias is the only
    // binding in scope; the pre-alias name never appears as a reference. Match on
    // the alias when present (otherwise the name) to avoid false positives such as
    // a path param `z` colliding with `z as zod` (#3695).
    const identifier = e.alias?.length ? e.alias : e.name;

    if (!identifier) {
      return false;
    }

    return referencedIdentifiers.has(identifier);
  });

  if (toAdds.length === 0) {
    return;
  }

  const groupedBySpecKey: Record<
    string,
    { types: GeneratorImport[]; values: GeneratorImport[] }
  > = { default: { types: [], values: [] } };
  for (const dep of toAdds) {
    const key = 'default';

    if (
      dep.values &&
      (isAllowSyntheticDefaultImports || !dep.syntheticDefaultImport)
    ) {
      groupedBySpecKey[key].values.push(dep);
    } else {
      groupedBySpecKey[key].types.push(dep);
    }
  }

  return (
    Object.entries(groupedBySpecKey)
      .map(([key, { values, types }]) => {
        let dep = '';

        if (values.length > 0) {
          dep += generateDependency({
            deps: values,
            isAllowSyntheticDefaultImports,
            dependency,
            projectName,
            key,
            onlyTypes: false,
          });
        }

        if (types.length > 0) {
          let uniqueTypes = types;
          if (values.length > 0) {
            uniqueTypes = types.filter(
              (t) =>
                !values.some(
                  (v) =>
                    v.name === t.name && (v.alias ?? '') === (t.alias ?? ''),
                ),
            );
          }
          if (uniqueTypes.length > 0) {
            if (values.length > 0) {
              dep += '\n';
            }
            dep += generateDependency({
              deps: uniqueTypes,
              isAllowSyntheticDefaultImports,
              dependency,
              projectName,
              key,
              onlyTypes: true,
            });
          }
        }

        return dep;
      })
      .join('\n') + '\n'
  );
}

export function addDependency({
  implementation,
  ...options
}: AddDependencyOptions) {
  return addDependencyFromIdentifiers({
    ...options,
    referencedIdentifiers: getReferencedIdentifiers(implementation),
  });
}

function getLibName(code: string) {
  const splitString = code.split(' from ');
  return (splitString.at(-1) ?? '').split(';')[0].trim();
}

/** Whether an export renders as a default or namespace binding, not a named one. */
const isWholeModuleBinding = (e: GeneratorImport) =>
  !!e.default || !!e.namespaceImport || !!e.syntheticDefaultImport;

/**
 * Folds entries that target the same module into the first one, so a file
 * gets at most one value import and one `import type` per module. A client's
 * static dependencies and the per-operation imports that carry an
 * `importPath` (e.g. `HttpHeaders` from `@angular/common/http`) otherwise
 * render as separate statements. Only entries made solely of named imports
 * merge: a default or namespace binding stays in its own entry, since
 * `import type Foo, { Bar }` is invalid and a statement holds one default.
 */
function mergeDependenciesByModule(
  imports: readonly {
    exports: readonly GeneratorImport[];
    dependency: string;
  }[],
): { exports: readonly GeneratorImport[]; dependency: string }[] {
  const merged: { exports: GeneratorImport[]; dependency: string }[] = [];
  const byModule = new Map<string, { exports: GeneratorImport[] }>();
  for (const dep of imports) {
    const namedOnly = !dep.exports.some(isWholeModuleBinding);
    const target = namedOnly ? byModule.get(dep.dependency) : undefined;
    if (target) {
      target.exports.push(...dep.exports);
      continue;
    }
    const entry = { exports: [...dep.exports], dependency: dep.dependency };
    merged.push(entry);
    if (namedOnly) byModule.set(dep.dependency, entry);
  }
  return merged;
}

export function generateDependencyImports(
  implementation: string,
  imports: {
    exports: readonly GeneratorImport[];
    dependency: string;
  }[],
  projectName: string | undefined,
  hasSchemaDir: boolean,
  isAllowSyntheticDefaultImports: boolean,
): string {
  if (imports.length === 0) {
    return '';
  }

  const referencedIdentifiers = getReferencedIdentifiers(
    stripComments(implementation, { keepTemplateExpressions: true }),
  );
  const dependencies = mergeDependenciesByModule(imports)
    .map((dep) =>
      addDependencyFromIdentifiers({
        ...dep,
        referencedIdentifiers,
        projectName,
        hasSchemaDir,
        isAllowSyntheticDefaultImports,
      }),
    )
    .filter((x): x is string => Boolean(x))
    .toSorted((a, b) => {
      const aLib = getLibName(a);
      const bLib = getLibName(b);

      if (aLib === bLib) {
        return 0;
      }

      if (aLib.startsWith("'.") && !bLib.startsWith("'.")) {
        return 1;
      }
      return aLib < bLib ? -1 : 1;
    })
    .join('\n');

  return dependencies ? dependencies + '\n' : '';
}

export function generateVerbImports(
  { response, body, queryParams, props, headers, params }: GeneratorVerbOptions,
  errorAlias = 'ErrorSchema',
): GeneratorImport[] {
  const imports: GeneratorImport[] = [
    ...response.imports,
    ...body.imports,
    ...props.flatMap((prop) =>
      prop.type === GetterPropType.NAMED_PATH_PARAMS
        ? [{ name: prop.schema.name }]
        : [],
    ),
    ...(queryParams ? [{ name: queryParams.schema.name }] : []),
    ...(headers ? [{ name: headers.schema.name }] : []),
    ...params.flatMap<GeneratorImport>(({ imports }) => imports),
  ];

  // Zod schema named `Error` is a common collision with the global `Error` value.
  // If we need it as a runtime value (e.g. `.parse()`), alias the value import
  // (default `ErrorSchema`, or a collision-free name when `ErrorSchema` exists)
  // while keeping the `Error` type available.
  return imports.flatMap((imp) => {
    if (imp.name !== 'Error' || !imp.values || imp.alias) {
      return [imp];
    }

    return [
      // Type-only import keeps `Error` usable as a type.
      { ...imp, values: undefined },
      // Value import is aliased to avoid shadowing `globalThis.Error`.
      { ...imp, alias: errorAlias, values: true },
    ];
  });
}
