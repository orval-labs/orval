import { HttpEventType } from '@angular/common/http';
import type {
  OnInit} from '@angular/core';
import {
  Component,
  inject,
  signal,
} from '@angular/core';
import { JsonPipe } from '@angular/common';
import { z } from 'zod';
import { PetsService as ZodPetsService } from '../api/endpoints-zod/pets/pets.service';
import type { Pets } from '../api/endpoints-zod/model';
import { DemoPageFrameComponent } from './demo-page-frame.component';
import {
  ActionResultComponent,
  type ActionResult,
} from './ui/action-result.component';
import { BadgeComponent } from './ui/badge.component';
import { DemoPanelComponent } from './ui/demo-panel.component';
import { LoadingComponent } from './ui/loading.component';
import { PetListComponent } from './ui/pet-list.component';

/**
 * Demo component showing Zod runtime validation with Angular HttpClient services.
 *
 * This uses a PetsService generated with:
 *   - `client: 'angular'`
 *   - `schemas: { type: 'zod' }`
 *   - `override.angular.runtimeValidation: true`
 *
 * Eligible JSON responses are piped through `Schema.parse()` in the RxJS
 * pipeline, which means invalid responses throw a ZodError at runtime.
 */
@Component({
  selector: 'app-zod-validation-demo',
  imports: [
    JsonPipe,
    ActionResultComponent,
    BadgeComponent,
    DemoPageFrameComponent,
    DemoPanelComponent,
    LoadingComponent,
    PetListComponent,
  ],
  templateUrl: './zod-validation-demo.html',
  styleUrls: [
    './demo-page.styles.css',
    './ui/button.css',
    './zod-validation-demo.css',
  ],
})
export class ZodValidationDemo implements OnInit {
  private readonly petsService = inject(ZodPetsService);
  private readonly demoVersion = 1;

  protected readonly highlights = [
    'Invalid JSON responses surface as a ZodError on the error channel',
    'body, response, and terminal events flows all validate',
  ] as const;

  protected readonly searchPets = signal<Pets | null>(null);
  protected readonly searchError = signal<string | null>(null);

  protected readonly singlePet = signal<Record<string, unknown> | null>(null);
  protected readonly showPetError = signal<string | null>(null);

  protected readonly createLoading = signal(false);
  protected readonly createResult = signal<ActionResult | null>(null);

  protected readonly observeResults = signal<
    { mode: string; status: string }[]
  >([]);

  private readonly DEMO_PARAMS = {
    requirednullableString: null,
    requirednullableStringTwo: 'test',
  };

  ngOnInit() {
    this.loadSearchPets();
    this.loadSinglePet();
    this.loadObserveModes();
  }

  private loadSearchPets() {
    this.petsService
      .searchPets(this.DEMO_PARAMS, this.demoVersion, {
        params: {
          demoValidation: '1',
          demoMode: 'search',
        },
      })
      .subscribe({
        next: (pets) => this.searchPets.set(pets),
        error: (err) => this.searchError.set(this.formatZodError(err)),
      });
  }

  private loadSinglePet() {
    this.petsService
      .showPetById('1', 'application/json', this.demoVersion, {
        params: {
          demoValidation: '1',
        },
      })
      .subscribe({
        next: (pet) => this.singlePet.set(pet as Record<string, unknown>),
        error: (err) => this.showPetError.set(this.formatZodError(err)),
      });
  }

  private loadObserveModes() {
    const results = new Map<string, string>();

    const updateResults = (mode: string, status: string) => {
      if (results.has(mode)) {
        return;
      }

      results.set(mode, status);

      if (results.size === 3) {
        this.observeResults.set(
          ['body', 'events', 'response'].map((orderedMode) => ({
            mode: orderedMode,
            status: results.get(orderedMode) ?? 'Pending',
          })),
        );
      }
    };

    // Body mode - validates
    this.petsService
      .searchPets(this.DEMO_PARAMS, this.demoVersion, {
        observe: 'body',
        params: {
          demoValidation: '1',
          demoMode: 'body',
        },
      })
      .subscribe({
        next: () => {
          updateResults('body', '✅ Validated & received');
        },
        error: (err) => {
          updateResults('body', `❌ ${this.formatZodError(err)}`);
        },
      });

    // Events mode - validates on the terminal HttpResponse event
    this.petsService
      .searchPets(this.DEMO_PARAMS, this.demoVersion, {
        observe: 'events',
        params: {
          demoValidation: '1',
          demoMode: 'events',
        },
      })
      .subscribe({
        next: (event) => {
          if (event.type !== HttpEventType.Response) {
            return;
          }

          updateResults('events', '✅ Validated terminal response event');
        },
        error: (err) => {
          updateResults('events', `❌ ${this.formatZodError(err)}`);
        },
      });

    // Response mode - validates cloned response bodies
    this.petsService
      .searchPets(this.DEMO_PARAMS, this.demoVersion, {
        observe: 'response',
        params: {
          demoValidation: '1',
          demoMode: 'response',
        },
      })
      .subscribe({
        next: () => {
          updateResults('response', '✅ Validated response body');
        },
        error: (err) => {
          updateResults('response', `❌ ${this.formatZodError(err)}`);
        },
      });
  }

  /**
   * Format error for display, handling both ZodError and generic errors.
   */
  private formatZodError(err: unknown): string {
    if (err instanceof z.ZodError) {
      const previewLimit = 3;
      const preview = err.issues
        .slice(0, previewLimit)
        .map((issue) => {
          const path = issue.path.length ? issue.path.join('.') : 'root';
          return `${path}: ${issue.message}`;
        })
        .join(' | ');
      const remaining = err.issues.length - previewLimit;

      return remaining > 0
        ? `ZodError (${err.issues.length} issues) — ${preview} | +${remaining} more`
        : `ZodError (${err.issues.length} issues) — ${preview}`;
    }
    // Fallback for other error types
    if (err instanceof Error) {
      return err.message;
    }
    return String(err);
  }

  createPet() {
    this.createLoading.set(true);
    this.createResult.set(null);

    this.petsService.createPets({ name: 'Buddy', tag: 'dog' }).subscribe({
      next: () => {
        this.createResult.set({
          success: true,
          message: 'Pet created successfully (void response, no .parse())',
        });
        this.createLoading.set(false);
      },
      error: (err) => {
        this.createResult.set({
          success: false,
          message: this.formatZodError(err),
        });
        this.createLoading.set(false);
      },
    });
  }
}
