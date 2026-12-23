// The phone app reads where the server is from the website, so its address is not written in the code.
let configPromise

export function getConfig() {
  configPromise ??= fetch('https://heyreminders.com/config.json')
    .then((r) => {
      if (!r.ok) throw new Error(`Config ${r.status}`)
      return r.json()
    })
    .catch((err) => {
      configPromise = undefined // no connection yet: asked again next time
      throw err
    })
  return configPromise
}
