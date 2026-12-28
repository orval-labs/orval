import ky, { type HTTPError, type KyError, type Options } from 'ky';

const api = ky.create({
  prefix: 'https://api.example.test',
  headers: { 'X-Client': 'custom-ky' },
});

export const customKy = async <T>(
  url: string,
  options?: Options,
): Promise<T> => {
  const res = await api(url, options);
  const type = res.headers.get('content-type')?.toLowerCase() ?? '';
  const isEmpty = [204, 205].includes(res.status);
  const body = await res.text();
  // Only a text response has a value when its body is empty.
  const text = body || (!isEmpty && type.startsWith('text/') ? '' : undefined);
  const data: unknown = text && type.includes('json') ? JSON.parse(text) : text;

  return { data, status: res.status, headers: res.headers } as T;
};

// Only an `HTTPError` has a response, a timeout or network error does not.
export type ErrorType<ErrorData> = KyError &
  Partial<Pick<HTTPError<ErrorData>, 'data' | 'request' | 'response'>>;
