import AppNav from './components/AppNav.jsx'
import AssistantPanel from './components/AssistantPanel.jsx'
import Dashboard from './components/Dashboard.jsx'
import SignIn from './components/SignIn.jsx'
import useHashRoute from './lib/useHashRoute.js'

// No login for now: the app opens straight in as Pamina. Her data is saved in this
// browser under "pamina" until real sign-in (Cognito) moves it to the cloud.
const USER = { email: 'pamina', name: 'Pamina' }

export default function App() {
  const [route, navigate] = useHashRoute()

  return (
    <div className="min-h-screen text-tone-100">
      <AppNav route={route} onNavigate={navigate} user={USER} />
      <SignIn />
      <main>
        {/* The assistant stays mounted on the dashboard so the call, timers and alerts keep running */}
        <div hidden={route === 'dashboard'}>
          <AssistantPanel user={USER} active={route !== 'dashboard'} />
        </div>
        {route === 'dashboard' && <Dashboard user={USER} />}
      </main>
    </div>
  )
}
