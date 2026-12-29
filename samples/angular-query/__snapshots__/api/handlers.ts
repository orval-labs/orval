import { http, HttpResponse } from 'msw';
import {
  getPetsMock,
  getListPetsResponseMock,
  getSearchPetsResponseMock,
} from './endpoints/pets/pets.msw';

export const handlers = [
  ...getPetsMock(),
  // The no-transformer and custom-instance clients call these paths without a
  // version prefix.
  http.get('*/pets', () => HttpResponse.json(getListPetsResponseMock())),
  http.get('*/search', () => HttpResponse.json(getSearchPetsResponseMock())),
];
