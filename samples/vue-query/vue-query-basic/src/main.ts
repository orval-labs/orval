import { createApp } from 'vue';
import App from './App.vue';
import { VueQueryPlugin } from '@tanstack/vue-query';

const enableMocking = async () => {
  if (import.meta.env.DEV) {
    const { worker } = await import('./mock');
    await worker.start();
  }
};

enableMocking().then(() => {
  const app = createApp(App);
  app.use(VueQueryPlugin);
  app.mount('#app');
});
