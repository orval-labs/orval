# SolidStart Client

Uses native SolidStart primitives (`query()` and `action()` from `@solidjs/router`) instead of TanStack Query.

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: { target: './petstore.yaml' },
    output: {
      client: 'solid-start',
      mode: 'tags-split',
      target: 'src/api/petstore.ts',
      schemas: 'src/api/model',
      mock: true,
    },
  },
});
```

Generated output:

```ts
import { query, action } from '@solidjs/router';

export const SwaggerPetstore = {
  // GET requests -> query() with automatic caching
  listPets: query(async (params: ListPetsParams) => {
    const queryString = new URLSearchParams(
      params as Record<string, string>,
    ).toString();
    const url = queryString ? `/pets?${queryString}` : `/pets`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    return response.json() as Promise<Pets>;
  }, 'listPets'),

  // POST/PUT/PATCH/DELETE -> action() (mutations, not cached)
  createPets: action(async (createPetsBody: CreatePetsBody) => {
    const response = await fetch('/pets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(createPetsBody),
    });
    return response.json() as Promise<Pet>;
  }, 'createPets'),
};
```

## Cache Invalidation & Component Usage

```tsx
import { createAsync, revalidate, useAction } from '@solidjs/router';
import { Suspense } from 'solid-js';

// Invalidate all instances or a specific argument set
revalidate(SwaggerPetstore.listPets.key);
revalidate(SwaggerPetstore.showPetById.keyFor('pet-123'));

function PetDetails(props: { petId: string }) {
  const pet = createAsync(() => SwaggerPetstore.showPetById(props.petId));
  const deletePet = useAction(SwaggerPetstore.deletePetById);
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <h1>{pet()?.name}</h1>
      <button onClick={() => deletePet(props.petId)}>Delete</button>
    </Suspense>
  );
}
```
