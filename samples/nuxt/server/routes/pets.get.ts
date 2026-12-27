import { defineHandler, getQuery } from 'nuxt/server';

const pets = [
  { id: 1, name: 'Rex', tag: 'dog' },
  { id: 2, name: 'Tom', tag: 'cat' },
];

export default defineHandler((event) => {
  const { limit } = getQuery(event);

  return limit ? pets.slice(0, Number(limit)) : pets;
});
