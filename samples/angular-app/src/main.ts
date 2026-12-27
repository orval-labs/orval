import { isDevMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { AppShell } from './app/app.shell';

async function prepareApp() {
  if (isDevMode()) {
    const [{ worker }, { HttpNetworkFrame }] = await Promise.all([
      import('./orval/browser'),
      import('msw/experimental'),
    ]);
    return worker.start({
      onUnhandledFrame({ frame, defaults }) {
        if (
          frame instanceof HttpNetworkFrame &&
          new URL(frame.data.request.url).pathname.startsWith('/v')
        ) {
          defaults.warn();
        }
      },
    });
  }

  return Promise.resolve();
}

await prepareApp();
bootstrapApplication(AppShell, appConfig).catch((err) => console.error(err));
