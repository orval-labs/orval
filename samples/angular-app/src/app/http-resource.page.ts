import { Component, signal } from '@angular/core';

import {
  listPetsResource,
  showPetByIdResource,
} from '../api/http-resource/pets/pets.service';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import { PetResourcePanelsComponent } from './pet-resource-panels.component';

@Component({
  selector: 'app-http-resource-page',
  imports: [DemoPageFrameComponent, PetResourcePanelsComponent],
  templateUrl: './http-resource.page.html',
})
export class HttpResourcePage {
  protected readonly highlights = [
    'Generated listPetsResource() and showPetByIdResource() helpers',
    'Passing signals as arguments refetches when they change',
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
