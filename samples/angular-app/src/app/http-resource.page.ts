import {
  Component,
  computed,
  debounced,
  linkedSignal,
  type Resource,
  resourceFromSnapshots,
  type ResourceSnapshot,
  signal,
} from '@angular/core';

import {
  listPetsResource,
  searchPetsResource,
  showPetByIdResource,
  toResourceState,
} from '../api/http-resource/pets/pets.service';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import { PetResourcePanelsComponent } from './pet-resource-panels.component';
import { DemoPanelComponent } from './ui/demo-panel.component';
import { PetListComponent } from './ui/pet-list.component';

function keepPreviousValue<T>(source: Resource<T>): Resource<T> {
  return resourceFromSnapshots(
    linkedSignal<ResourceSnapshot<T>, ResourceSnapshot<T>>({
      source: source.snapshot,
      computation: (current, previous) => {
        const last = previous?.value;
        if (!last || last.status === 'error' || last.value === undefined) {
          return current;
        }

        if (
          current.status === 'loading' ||
          (current.status === 'reloading' && current.value === undefined)
        ) {
          return { status: current.status, value: last.value };
        }
        if (current.status === 'error') {
          return { status: 'resolved', value: last.value };
        }
        return current;
      },
    }),
  );
}

@Component({
  selector: 'app-http-resource-page',
  imports: [
    DemoPageFrameComponent,
    DemoPanelComponent,
    PetListComponent,
    PetResourcePanelsComponent,
  ],
  templateUrl: './http-resource.page.html',
  styleUrls: ['./demo-page.styles.css', './ui/button.css'],
})
export class HttpResourcePage {
  protected readonly highlights = [
    'Generated listPetsResource() and showPetByIdResource() helpers',
    'Passing signals as arguments refetches when they change',
    'Debounced search keeps previous results while loading and retrying',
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

  protected readonly term = signal('');
  private readonly delayed = debounced(this.term, 300);
  private readonly params = computed(() => {
    const text = this.delayed.value()?.trim();
    return text
      ? { requirednullableString: text, requirednullableStringTwo: null }
      : undefined;
  });
  private readonly request = searchPetsResource(this.params);
  protected readonly pets = keepPreviousValue(this.request.asReadonly());
  protected readonly search = toResourceState(this.request);
}
