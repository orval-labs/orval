export const apiFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', 'Bearer token');
  return fetch(input, { ...init, headers });
};
