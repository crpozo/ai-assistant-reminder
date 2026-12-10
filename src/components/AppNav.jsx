import ThemeToggle from './ThemeToggle.jsx'
import { GridIcon, SparkIcon } from './Icons.jsx'
import { initials } from '../lib/user.js'
import useGoogle, { signInWithGoogle, signOutOfGoogle } from '../lib/google.js'

const TABS = [
  { id: 'assistant', label: 'Assistant', Icon: SparkIcon },
  { id: 'dashboard', label: 'Dashboard', Icon: GridIcon },
]

export default function AppNav({ route, onNavigate, user }) {
  const { profile } = useGoogle()
  const who = profile ? { email: profile.email, name: profile.name || profile.email } : user
  return (
    <header className="sticky top-0 z-30 border-b border-fg/[0.06] bg-bg/80 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-8">
        {/* Section switcher */}
        <nav aria-label="Sections" className="flex gap-1 rounded-xl border border-fg/[0.08] bg-sunken p-1">
          {TABS.map(({ id, label, Icon }) => {
            const active = route === id
            return (
              <a
                key={id}
                href={`#/${id}`}
                onClick={(e) => {
                  e.preventDefault()
                  onNavigate(id)
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-ui sm:gap-2 sm:px-4 ${
                  active ? 'bg-card text-fg shadow-card' : 'text-tone-400 hover:text-fg'
                }`}
              >
                <Icon width={16} height={16} className={active ? 'text-accent' : ''} />
                {label}
              </a>
            )
          })}
        </nav>

        {/* Account */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <ThemeToggle />
          <span
            title={profile ? profile.email : who?.name}
            className="hidden h-10 items-center gap-2 rounded-full border border-fg/10 bg-fg/[0.03] p-1 md:flex xl:pr-4"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-blue-700 text-xs font-semibold text-white">
              {initials(who?.email)}
            </span>
            <span className="hidden max-w-44 truncate text-sm text-tone-200 xl:block">{who?.name}</span>
          </span>
          {/* Google account: her calendar is the same on every device once she signs in */}
          <button
            type="button"
            onClick={() => (profile ? signOutOfGoogle() : signInWithGoogle())}
            className="h-10 rounded-full border border-fg/10 bg-fg/[0.03] px-3 text-sm font-medium whitespace-nowrap text-tone-200 transition-ui hover:border-cyan-400/50 hover:text-fg sm:px-4"
          >
            {profile ? (
              'Sign out'
            ) : (
              <>
                Sign in<span className="hidden sm:inline"> with Google</span>
              </>
            )}
          </button>
        </div>
      </div>
    </header>
  )
}
