import { Component, input } from '@angular/core';

import { LoadingComponent } from './loading.component';
import { PetCardComponent, type PetCardData } from './pet-card.component';

@Component({
  selector: 'app-pet-list',
  imports: [LoadingComponent, PetCardComponent],
  template: `
    @if (loading()) {
      <app-loading label="Loading pets…" />
    } @else if (error()) {
      <p class="error" role="alert">Failed to load pets: {{ error() }}</p>
    } @else if (pets().length) {
      <div class="pet-grid" role="list" [attr.aria-label]="label()">
        @for (pet of pets(); track pet.id) {
          <app-pet-card [pet]="pet" />
        }
      </div>
    } @else {
      <p class="empty">No pets returned.</p>
    }
  `,
  styles: `
    .pet-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 12px;
    }

    .error {
      color: var(--error);
    }

    .empty {
      color: var(--text-2);
    }

    @media (max-width: 480px) {
      .pet-grid {
        grid-template-columns: 1fr;
      }
    }
  `,
})
export class PetListComponent {
  readonly label = input.required<string>();
  readonly pets = input.required<readonly PetCardData[]>();
  readonly loading = input(false);
  readonly error = input<string>();
}
