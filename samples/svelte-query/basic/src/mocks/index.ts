if (typeof window === 'undefined') {
  import('./server').then(({ server }) =>
    server.listen({ onUnhandledFrame: 'bypass' }),
  );
} else {
  import('./browser').then(({ worker }) =>
    worker.start({ onUnhandledFrame: 'bypass' }).catch(console.warn),
  );
}
