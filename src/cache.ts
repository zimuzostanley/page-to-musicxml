export function enableCache() {
  if ('serviceWorker' in navigator)
    void navigator.serviceWorker
      .register('./offline.js', { scope: './', updateViaCache: 'none' })
      .catch(() => {
        // Browsers that restrict cross-site workers can still scan online.
      })
}
