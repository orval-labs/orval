import { JsonPipe } from '@angular/common';
import { Component, computed, input, type Resource } from '@angular/core';

import { BadgeComponent } from './ui/badge.component';
import { DemoPanelComponent } from './ui/demo-panel.component';
import type { PetCardData } from './ui/pet-card.component';
import { PetListComponent } from './ui/pet-list.component';

/**
 * Renders the generated list and by-id resources. `value()` throws while a
 * resource is in an error state, so every read is guarded with `hasValue()`.
 */
@Component({
  selector: 'app-pet-resource-panels',
  imports: [JsonPipe, BadgeComponent, DemoPanelComponent, PetListComponent],
  template: `
    <div class="demo-grid">
      <app-demo-panel
        title="listPetsResource()"
        description="Signal-backed list resource."
      >
        <app-badge panel-badge>Status: {{ listResource().status() }}</app-badge>

        <app-pet-list
          label="Pets list from listPetsResource()"
          [pets]="pets()"
          [loading]="listResource().isLoading()"
          [error]="listResource().error()?.message"
        />
      </app-demo-panel>

      <section class="panel-stack">
        <app-demo-panel
          title="showPetByIdResource()"
          description="Summary computed from the resource value."
          compact
        >
          <app-badge panel-badge>Status: {{ petResource().status() }}</app-badge>

          @if (petResource().error(); as error) {
            <p class="error">Failed to load pet: {{ error.message }}</p>
          } @else {
            <pre>{{ petSummary() }}</pre>
          }
        </app-demo-panel>

        <app-demo-panel title="Raw resource value" compact>
          <pre>{{ pet() | json }}</pre>
        </app-demo-panel>
      </section>
    </div>
  `,
  styleUrl: './demo-page.styles.css',
})
export class PetResourcePanelsComponent {
  readonly listResource =
    input.required<Resource<readonly PetCardData[] | undefined>>();
  readonly petResource =
    input.required<Resource<PetCardData | string | undefined>>();

  protected readonly pets = computed(() => {
    const resource = this.listResource();
    return resource.hasValue() ? resource.value() : [];
  });

  protected readonly pet = computed(() => {
    const resource = this.petResource();
    return resource.hasValue() ? resource.value() : undefined;
  });

  protected readonly petSummary = computed(() => {
    const pet = this.pet();
    if (pet === undefined) {
      return 'Loading…';
    }

    return typeof pet === 'string' ? pet : `${pet.name} (#${pet.id})`;
  });
}
