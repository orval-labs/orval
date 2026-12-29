import { Component, signal } from '@angular/core';

import {
  listPetsResource,
  showPetByIdResource,
} from '../api/http-resource-zod/pets/pets.service';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import { PetResourcePanelsComponent } from './pet-resource-panels.component';

@Component({
  selector: 'app-http-resource-zod-page',
  imports: [DemoPageFrameComponent, PetResourcePanelsComponent],
  templateUrl: './http-resource-zod.page.html',
})
export class HttpResourceZodPage {
  protected readonly highlights = [
    'runtimeValidation parses each response with its generated Zod schema',
    'A failed parse surfaces as a ZodError on the error() signal',
  ] as const;

  protected readonly version = signal(1);
  protected readonly petId = signal('1');

  protected readonly listResource = listPetsResource(
    'application/json',
    undefined,
    this.version,
  );
  protected readonly petByIdResource = showPetByIdResource(
    this.petId,
    'application/json',
    this.version,
  );
}
