import type { NewPet, Pet } from '../petstore.openapi.yaml';
import { createPet, listPets } from './api/endpoints';

// The types come from the spec itself. Editing the spec updates them, even
// before it is saved.
export async function addCat(name: string): Promise<Pet> {
  const newPet: NewPet = { name, tag: 'cat' };
  const response = await createPet(newPet);
  if (response.status !== 201) {
    throw new Error(`Failed to create ${name}`);
  }
  return response.data;
}

export async function listCatNames(): Promise<string[]> {
  const response = await listPets({ limit: 10 });
  return response.status === 200
    ? response.data.filter((pet) => pet.tag === 'cat').map((pet) => pet.name)
    : [];
}
