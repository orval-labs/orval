<script>
  import { onMount } from 'svelte';
  import '../app.css';

  onMount(() => {
    void import('../mocks/browser').then(({ worker }) =>
      worker.start({ onUnhandledFrame: 'bypass' }).catch(console.warn),
    );
  });
</script>

<slot />
