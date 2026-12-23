import './src/setup.js' // first: the shared code reads the phone's storage as it loads
import { registerRootComponent } from 'expo'
import App from './App.js'

registerRootComponent(App)
