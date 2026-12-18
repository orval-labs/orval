import {
  GetApiRequiredCatResponse as GetApiRequiredCatResponseV3,
  GetApiPetTrainingResponse as GetApiPetTrainingResponseV3,
} from '../generated/zod/enums-v3/enums-v3';
import {
  GetApiRequiredCatResponse,
  GetApiPetTrainingResponse,
} from '../generated/zod/enums/enums';

// Zod 4
const componentValue = GetApiPetTrainingResponse.enum;
componentValue.Expert satisfies 4;

const pet = GetApiRequiredCatResponse.shape.petsRequested.unwrap().element;
const color = pet.shape.colours.element;
color.enum.Black satisfies 'BLACK';

// Zod 3
const componentValueV3 = GetApiPetTrainingResponseV3.enum;
componentValueV3.Expert satisfies 4;

const petV3 = GetApiRequiredCatResponseV3.shape.petsRequested.unwrap().element;
const colorV3 = petV3.shape.colours.element;
colorV3.enum.Black satisfies 'BLACK';
