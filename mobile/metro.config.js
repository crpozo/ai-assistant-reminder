// The app shares its logic with the web app (../src/lib). Where the web uses the browser, the file beside it
// ending in .native.js takes its place here (mic.js → mic.native.js).
const { existsSync } = require('node:fs')
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const shared = path.resolve(__dirname, '../src/lib')
config.watchFolders = [...(config.watchFolders ?? []), shared]

config.resolver.resolveRequest = (context, name, platform) => {
  if (name.startsWith('.') && name.endsWith('.js')) {
    const native = path.resolve(path.dirname(context.originModulePath), name.replace(/\.js$/, '.native.js'))
    if (native.startsWith(shared + path.sep) && existsSync(native)) return { type: 'sourceFile', filePath: native }
  }
  // Packages always come from this project: the web's node_modules has its own copy of React
  const fromShared = context.originModulePath.startsWith(shared + path.sep) && !name.startsWith('.')
  return context.resolveRequest(fromShared ? { ...context, originModulePath: path.join(__dirname, 'index.js') } : context, name, platform)
}

module.exports = config
