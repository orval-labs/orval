import { Component, input } from '@angular/core';

export type ActionResult = Readonly<{ success: boolean; message: string }>;

@Component({
  selector: 'app-action-result',
  host: { 'aria-live': 'polite' },
  template: `
    @if (result(); as result) {
      <p [class.success]="result.success" [class.failure]="!result.success">
        {{ result.success ? '✓' : '✕' }} {{ result.message }}
      </p>
    }
  `,
  styles: `
    :host {
      display: block;
    }

    p {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 0.88rem;
    }

    .success {
      color: var(--success);
      background: var(--success-dim);
      border: 1px solid oklch(0.75 0.16 148 / 0.3);
    }

    .failure {
      color: var(--error);
      background: var(--error-dim);
      border: 1px solid oklch(0.68 0.22 22 / 0.3);
    }
  `,
})
export class ActionResultComponent {
  readonly result = input.required<ActionResult | null>();
}
