# Custom HTTP Client (Mutator) & Fetch Options

Replace the default HTTP implementation with a custom mutator, or configure the built-in Fetch client.

## Basic Axios Mutator

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      target: './src/api/petstore.ts',
      override: {
        mutator: {
          path: './api/mutator/custom-instance.ts',
          name: 'customInstance',
        },
      },
    },
  },
});
```

```ts
// custom-instance.ts
import Axios, { type AxiosRequestConfig, type AxiosError } from 'axios';

export const AXIOS_INSTANCE = Axios.create({ baseURL: '' }); // Set your bundler env var (e.g. import.meta.env.VITE_API_URL) or server base URL

export const customInstance = <T>(config: AxiosRequestConfig): Promise<T> =>
  AXIOS_INSTANCE({ ...config }).then(({ data }) => data);

export type ErrorType<Error> = AxiosError<Error>;
export type BodyType<BodyData> = BodyData;
```

## Token Injection (Interceptor vs React Context)

For a static or storage-backed token outside React, attach a single request interceptor to `AXIOS_INSTANCE`:

```ts
AXIOS_INSTANCE.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
```

For React state-driven auth, keep `AXIOS_INSTANCE` free of any competing token interceptor and register/eject one from `AuthProvider` whenever `token` changes:

```tsx
// auth.context.tsx
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';

import { AXIOS_INSTANCE } from './api/mutator/custom-instance';

type AuthProviderProps = { children: ReactNode; initialState?: string | null };
type TokenDispatch = Dispatch<SetStateAction<string | null>>;

const AuthContext = createContext<string | null>(null);
const AuthDispatchContext = createContext<TokenDispatch | null>(null);

export const AuthProvider = ({
  children,
  initialState = null,
}: AuthProviderProps) => {
  const [token, setToken] = useState<string | null>(initialState);

  useEffect(() => {
    const interceptorId = AXIOS_INSTANCE.interceptors.request.use((config) => {
      if (config.headers && token) {
        config.headers.set('Authorization', `Bearer ${token}`);
      }
      return config;
    });

    return () => {
      AXIOS_INSTANCE.interceptors.request.eject(interceptorId);
    };
  }, [token]);

  return (
    <AuthContext.Provider value={token}>
      <AuthDispatchContext.Provider value={setToken}>
        {children}
      </AuthDispatchContext.Provider>
    </AuthContext.Provider>
  );
};

export const useAuth = (): string | null => useContext(AuthContext);

export const useAuthDispatch = (): TokenDispatch => {
  const dispatch = useContext(AuthDispatchContext);
  if (dispatch === null) {
    throw new Error('useAuthDispatch must be used within AuthProvider');
  }
  return dispatch;
};
```

## Hook-Based Mutator (React)

Allows calling React hooks (`useAuth`, `useCallback`, etc.) inside the mutator (configure a Fetch-backed React Query client):

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'react-query',
      httpClient: 'fetch',
      target: './src/api/petstore.ts',
      override: {
        mutator: {
          path: './use-custom-fetch.ts',
          name: 'useCustomFetch',
        },
      },
    },
  },
});
```

```ts
// use-custom-fetch.ts
import { useCallback, useState } from 'react';

export function useCustomFetch() {
  const [baseUrl] = useState('');
  return useCallback(
    async <T>(url: string, options?: RequestInit): Promise<T> => {
      const response = await fetch(`${baseUrl}${url}`, {
        ...options,
        headers: new Headers(options?.headers),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (
        response.status === 204 ||
        response.headers.get('content-length') === '0'
      ) {
        return undefined as T;
      }
      return response.json() as Promise<T>;
    },
    [baseUrl],
  );
}
```

## Fetch Mutator with Content-Type Detection

Handle JSON, PDF/blob, and text responses cleanly:

```ts
// custom-fetch.ts
const getBody = <T>(res: Response): Promise<T> => {
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return res.json() as Promise<T>;
  if (contentType.includes('application/pdf')) return res.blob() as Promise<T>;
  return res.text() as Promise<T>;
};

export const customFetch = async <T>(
  url: string,
  options: RequestInit,
): Promise<T> => {
  const response = await fetch(url, {
    ...options,
    headers: { ...options.headers, Authorization: 'Bearer my-token' },
  });
  const data = await getBody<T>(response);
  return { status: response.status, data, headers: response.headers } as T;
};

export default customFetch;
```

## Fetch Client Config & v8 Options

Native Fetch API — zero runtime dependencies (browsers, Node.js, Cloudflare Workers, Deno):

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'fetch',
      target: './src/api/petstore.ts',
      schemas: {
        path: './src/api/model',
        type: 'zod',
      },
      baseUrl: {
        getBaseUrlFromSpecification: true,
        variables: {
          environment:
            process.env.NODE_ENV === 'production' ? 'api.prod' : 'api.dev',
        },
      },
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
          includeHttpErrorResponse: false,
          forceSuccessResponse: true,
          runtimeImplementationStyle: 'shared',
          httpClientInjection: 'factory',
          serializeResponseHeaders: false,
          runtimeValidation: true,
          jsonReviver: {
            path: './reviver.ts',
            name: 'dateReviver',
          },
        },
      },
    },
  },
});
```

`output.baseUrl` also accepts a runtime expression object (`{ runtime: 'getApiBaseUrl()', imports: [{ name: 'getApiBaseUrl', importPath: './config' }] }`).
