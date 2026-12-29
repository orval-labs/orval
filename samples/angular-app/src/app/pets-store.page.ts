import {
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { AsyncPipe, JsonPipe } from '@angular/common';
import { BehaviorSubject, shareReplay, switchMap } from 'rxjs';

import type { Pet, Pets } from '../api/http-client/model';
import { PetsService } from '../api/http-client/pets/pets.service';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import { toLoadState } from './load-state';
import {
  ActionResultComponent,
  type ActionResult,
} from './ui/action-result.component';
import { BadgeComponent } from './ui/badge.component';
import { DemoPanelComponent } from './ui/demo-panel.component';
import { PetListComponent } from './ui/pet-list.component';

@Component({
  selector: 'app-pets-store-page',
  imports: [
    AsyncPipe,
    JsonPipe,
    ActionResultComponent,
    BadgeComponent,
    DemoPageFrameComponent,
    DemoPanelComponent,
    PetListComponent,
  ],
  templateUrl: './pets-store.page.html',
  styleUrls: [
    './demo-page.styles.css',
    './ui/button.css',
    './pets-store.page.css',
  ],
})
export class PetsStorePage {
  private readonly petService = inject(PetsService);
  private readonly version = 1;
  private readonly petId = '1';
  private readonly refreshPets$ = new BehaviorSubject(0);

  protected readonly highlights = [
    'One generated method per operation, returning an Observable',
    'showPetById() has an overload for each response content type',
  ] as const;

  protected readonly draftName = signal('Buddy');
  protected readonly draftTag = signal('demo');
  protected readonly createLoading = signal(false);
  protected readonly createResult = signal<ActionResult | null>(null);

  protected readonly petsState$ = this.refreshPets$.pipe(
    switchMap(() =>
      toLoadState<Pets>(
        this.petService.listPets(undefined, this.version),
        [] as Pets,
      ),
    ),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  protected readonly petOverloads = [
    {
      accept: 'text/plain',
      state$: toLoadState<string>(
        this.petService.showPetById(this.petId, 'text/plain', this.version),
        '',
      ).pipe(shareReplay({ bufferSize: 1, refCount: true })),
    },
    {
      accept: 'application/xml',
      state$: toLoadState<string>(
        this.petService.showPetById(this.petId, 'application/xml', this.version),
        '',
      ).pipe(shareReplay({ bufferSize: 1, refCount: true })),
    },
    {
      accept: 'application/json',
      state$: toLoadState<Pet | string | undefined>(
        this.petService.showPetById(this.petId, 'application/json', this.version),
        undefined,
      ).pipe(shareReplay({ bufferSize: 1, refCount: true })),
    },
  ];

  protected readonly canSubmitCreate = computed(
    () =>
      this.draftName().trim().length > 0 &&
      this.draftTag().trim().length > 0 &&
      !this.createLoading(),
  );

  protected updateDraftName(event: Event) {
    const target = event.target as HTMLInputElement;
    this.draftName.set(target.value);
  }

  protected updateDraftTag(event: Event) {
    const target = event.target as HTMLInputElement;
    this.draftTag.set(target.value);
  }

  protected createPet(event: Event) {
    event.preventDefault();

    const name = this.draftName().trim();
    const tag = this.draftTag().trim();

    if (!name || !tag || this.createLoading()) {
      return;
    }

    this.createLoading.set(true);
    this.createResult.set(null);

    this.petService.createPets({ name, tag }, this.version).subscribe({
      next: () => {
        this.createLoading.set(false);
        this.createResult.set({
          success: true,
          message: `Created ${name} successfully.`,
        });
        this.refreshPets$.next(this.refreshPets$.value + 1);
      },
      error: (error: unknown) => {
        this.createLoading.set(false);
        this.createResult.set({
          success: false,
          message:
            error instanceof Error ? error.message : 'Unable to create pet.',
        });
      },
    });
  }
}
