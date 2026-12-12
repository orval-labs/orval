<script setup lang="ts">
import { useGetMe } from './gen/account/account';
import { useListPets } from './gen/pets/swaggerPetstore';

// `data` is the body, `error.data` the error body, both typed from the spec.
const { data: me, error } = useGetMe();
const { data: pets } = useListPets();
</script>

<template>
  <p v-if="me">Hi {{ me.name }}</p>
  <p v-else-if="error?.data">Not signed in: {{ error.data.code }}</p>
  <ul>
    <li v-for="pet in pets" :key="pet.id">{{ pet.name }}</li>
  </ul>
</template>
