import { AsyncPipe, JsonPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { shareReplay } from 'rxjs';

import type { Pets } from '../api/http-client-custom-params/model';
import { PetsService } from '../api/http-client-custom-params/pets/pets.service';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import { toLoadState } from './load-state';
import { BadgeComponent } from './ui/badge.component';
import { DemoPanelComponent } from './ui/demo-panel.component';
import { PetListComponent } from './ui/pet-list.component';

@Component({
  selector: 'app-http-client-custom-params-page',
  imports: [
    AsyncPipe,
    JsonPipe,
    BadgeComponent,
    DemoPageFrameComponent,
    DemoPanelComponent,
    PetListComponent,
  ],
  templateUrl: './http-client-custom-params.page.html',
  styleUrl: './demo-page.styles.css',
  styles: `
    .panel-note {
      margin-top: 12px;
      color: var(--text-2);
      font-size: 0.9rem;
    }
  `,
})
export class HttpClientCustomParamsPage {
  private readonly petService = inject(PetsService);
  private readonly version = 1;

  protected readonly highlights = [
    'Custom query parameter serialization for nullable and unusual params',
    'Service calls look the same as with the default client',
  ] as const;

  protected readonly queryParams = {
    requirednullableString: null,
    requirednullableStringTwo: 'demo',
  };

  protected readonly searchState$ = toLoadState<Pets>(
    this.petService.searchPets(this.queryParams, this.version, {
      params: {
        demoMode: 'custom-params',
      },
    }),
    [] as Pets,
  ).pipe(shareReplay({ bufferSize: 1, refCount: true }));
}
