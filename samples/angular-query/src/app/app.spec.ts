import { provideZonelessChangeDetection } from '@angular/core';
import {
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { App } from './app';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query';

import { waitFor } from '@testing-library/angular';
import { of } from 'rxjs';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideTanStackQuery(() => new QueryClient()),
      ],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render title', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain(
      'Hello, angular-app',
    );
  });

  it('should render pets', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;

    // Wait for async content to render
    await waitFor(
      () => {
        // Check for any rendered content (pets, loading states, or section headers)
        const content = compiled.querySelector('.section');
        expect(content).toBeTruthy();
      },
      { timeout: 3000 },
    );
  });
});

describe('App pet actions', () => {
  it('should update, patch and delete the selected pet', async () => {
    const requests: string[] = [];
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(
          withInterceptors([
            (req) => {
              requests.push(`${req.method} ${req.url}`);
              const petId = /^\/v1\/pets\/(\d+)$/.exec(req.url)?.[1];
              const body = petId
                ? { id: Number(petId), name: `Pet ${petId}` }
                : [];
              return of(new HttpResponse({ status: 200, body }));
            },
          ]),
        ),
        provideTanStackQuery(() => new QueryClient()),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    const click = (label: string) =>
      waitFor(() => {
        const button = [...compiled.querySelectorAll('button')].find(
          (element) => element.textContent?.trim() === label,
        );
        expect(button?.disabled).toBe(false);
        button!.click();
      });
    const waitForPet = (petId: string) =>
      waitFor(() => {
        expect(compiled.querySelector('.pet-details')?.textContent).toContain(
          `Pet ${petId}`,
        );
      });

    await waitForPet('1');

    for (const petId of ['2', '1']) {
      await click('Change Pet ID');
      await waitForPet(petId);
      requests.length = 0;

      await click('Update');
      await click('Patch');
      await click('Delete');

      await waitFor(() => {
        expect(
          requests.filter((request) => !request.startsWith('GET ')),
        ).toEqual([
          `PUT /v1/pets/${petId}`,
          `PATCH /v1/pets/${petId}`,
          `DELETE /v1/pets/${petId}`,
        ]);
      });
    }
  });
});
