import type { AngularOptions, ClientGeneratorsBuilder } from '@orval/core';

import { generateAngularBaseUrlExtraFiles } from './base-url';
import {
  generateAngular,
  generateAngularFooter,
  generateAngularHeader,
  generateAngularTitle,
  getAngularDependencies,
} from './http-client';
import {
  generateHttpResourceClient,
  generateHttpResourceExtraFiles,
  generateHttpResourceFooter,
  generateHttpResourceHeaderResult,
  getAngularHttpResourceDependencies,
} from './http-resource';
import { resolveHttpResourceMutators } from './http-resource-mutator';

export * from './base-url';
export * from './constants';
export * from './http-client';
export * from './http-resource';
export * from './types';
export * from './utils';

const httpClientBuilder: ClientGeneratorsBuilder = {
  client: generateAngular,
  header: generateAngularHeader,
  dependencies: getAngularDependencies,
  footer: generateAngularFooter,
  title: generateAngularTitle,
  extraFiles: generateAngularBaseUrlExtraFiles,
};

const httpResourceBuilder: ClientGeneratorsBuilder = {
  client: generateHttpResourceClient,
  resolveVerbOptions: resolveHttpResourceMutators,
  header: generateHttpResourceHeaderResult,
  dependencies: getAngularHttpResourceDependencies,
  footer: generateHttpResourceFooter,
  title: generateAngularTitle,
  extraFiles: generateAngularBaseUrlExtraFiles,
};

const bothClientBuilder: ClientGeneratorsBuilder = {
  ...httpClientBuilder,
  resolveVerbOptions: resolveHttpResourceMutators,
  extraFiles: async (
    verbOptions,
    output,
    context,
    schemaTagMap,
    schemaOutputPlan,
  ) => [
    ...(await generateHttpResourceExtraFiles(
      verbOptions,
      output,
      context,
      schemaTagMap,
      schemaOutputPlan,
    )),
    ...(await generateAngularBaseUrlExtraFiles(verbOptions, output, context)),
  ],
};

export const builder = () => (options?: AngularOptions) => {
  switch (options?.client) {
    case 'httpResource': {
      return httpResourceBuilder;
    }
    case 'both': {
      return bothClientBuilder;
    }
    default: {
      return httpClientBuilder;
    }
  }
};

export default builder;
