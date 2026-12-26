import { type HTTPError, isHTTPError, isTimeoutError } from 'ky';

import { createPets, listPets } from '../generated/ky/petstore/endpoints';
import { useShowPetById as useShowPetByIdWithMutator } from '../generated/ky/react-query-mutator/endpoints';
import {
  type Error as ApiError,
  useCreatePets,
  useShowPetById,
} from '../generated/ky/react-query/endpoints';
import { useShowPetById as useShowPetByIdSwr } from '../generated/ky/swr/endpoints';

const params = { sort: 'name' } as const;
const headers = { 'X-EXAMPLE': 'ONE' } as const;

// ky throws on an error response, so the success type needs no narrowing.
export const listPetNames = async () => {
  const { data, status } = await listPets(params, headers, {
    timeout: 5000,
    retry: { limit: 1 },
  });
  status satisfies 200;

  return data.map((pet) => pet.name);
};

export const rejectedOptions = () => [
  // @ts-expect-error An error response would be typed as a success.
  listPets(params, headers, { throwHttpErrors: false }),
  // @ts-expect-error `json` would replace the generated body.
  createPets({ name: 'Rex', tag: 'dog' }, params, headers, { json: {} }),
];

// `isHTTPError` narrows to the error body of the spec.
export const usePetError = () => {
  const { error } = useShowPetById('1', { ky: { retry: 0 } });
  if (isHTTPError(error)) {
    error satisfies HTTPError<ApiError>;
    return error.response.status;
  }

  return error?.message;
};

export const usePetErrorSwr = () => {
  const { error } = useShowPetByIdSwr('1', { ky: { retry: 0 } });
  if (isHTTPError(error)) {
    error satisfies HTTPError<ApiError>;
    return error.response.status;
  }

  return error?.message;
};

// An `HTTPError` has every member of a `TimeoutError`, but is not ruled out.
export const usePetTimeout = () => {
  const { error } = useShowPetById('1', { ky: { timeout: 5000 } });
  if (isTimeoutError(error)) {
    return error.request.url;
  } else if (isHTTPError(error)) {
    error satisfies HTTPError<ApiError>;
    return error.response.status;
  }

  return error?.message;
};

export const usePetErrorWithMutator = () => {
  const { error } = useShowPetByIdWithMutator('1');
  if (isTimeoutError(error)) {
    return error.request.url;
  } else if (isHTTPError(error)) {
    error satisfies HTTPError<ApiError>;
    return error.response.status;
  }

  // @ts-expect-error The error may have no response.
  return error?.response.status;
};

export const useCreatePetsStatus = () => {
  const { error } = useCreatePets({ ky: { headers: { 'X-Trace': 'abc' } } });

  // @ts-expect-error The error may have no response.
  return error?.response.status;
};
