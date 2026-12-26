import { AsyncPipe } from '@angular/common';
import {
  Component,
  inject,
  signal,
} from '@angular/core';
import { shareReplay } from 'rxjs';

import type { Pets } from '../api/http-both/model';
import { listPetsResource } from '../api/http-both/pets/pets.resource';
import { PetsService } from '../api/http-both/pets/pets.service';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import { toLoadState } from './load-state';
import { BadgeComponent } from './ui/badge.component';
import { DemoPanelComponent } from './ui/demo-panel.component';
import { PetListComponent } from './ui/pet-list.component';

@Component({
  selector: 'app-http-both-page',
  imports: [
    AsyncPipe,
    BadgeComponent,
    DemoPageFrameComponent,
    DemoPanelComponent,
    PetListComponent,
  ],
  templateUrl: './http-both.page.html',
  styleUrl: './demo-page.styles.css',
})
export class HttpBothPage {
  private readonly petService = inject(PetsService);

  protected readonly highlights = [
    'Both panels call the same /v1/pets endpoint',
    'Use the Observable for imperative flows and the signals for template reads',
  ] as const;

  protected readonly version = signal(1);

  protected readonly petsState$ = toLoadState<Pets>(
    this.petService.listPets('application/json', undefined, this.version()),
    [] as Pets,
  ).pipe(shareReplay({ bufferSize: 1, refCount: true }));

  protected readonly listResource = listPetsResource(
    'application/json',
    undefined,
    this.version,
  );
}
