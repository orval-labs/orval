import { Component, input } from '@angular/core';

@Component({
  selector: 'app-loading',
  host: { role: 'status' },
  template: `
    <span class="dot"></span>
    <span class="dot"></span>
    <span class="dot"></span>
    <span>{{ label() }}</span>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 0.85rem;
      color: var(--text-3);
    }

    .dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--accent);
      animation: pulse 1.2s ease-in-out infinite;
      opacity: 0.6;

      &:nth-child(2) {
        animation-delay: 0.2s;
      }
      &:nth-child(3) {
        animation-delay: 0.4s;
      }
    }

    @keyframes pulse {
      0%,
      100% {
        opacity: 0.3;
        transform: scale(0.8);
      }
      50% {
        opacity: 1;
        transform: scale(1.2);
      }
    }
  `,
})
export class LoadingComponent {
  readonly label = input.required<string>();
}
