// Where the server is: /config.json (written at publish time), or VITE_API_URL during local development.
// (the phone app has its own: config.native.js)
let configPromise

export function getConfig() {
  configPromise ??= fetch('/config.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((c) => ({ ...c, apiUrl: import.meta.env.VITE_API_URL || c.apiUrl }))
  return configPromise
}
