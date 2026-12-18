import NameList from './NameList.jsx'
import CalendarCard from './calendar/CalendarCard.jsx'
import { calendarCategories } from '../data/categories.js'
import useUserData from '../lib/userData.js'
import { signInWithGoogle } from '../lib/google.js'

export default function Dashboard({ user }) {
  const data = useUserData(user?.email)
  const { events, google } = data

  return (
    <section className="mx-auto flex max-w-[1600px] flex-col gap-6 px-4 py-6 sm:px-8 lg:py-8">
      {/* Not signed in with Google: everything lives in this browser only, and she can sign in here */}
      {(!google.profile || google.error) && (
        <p role="status" className="-mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-tone-400">
          {!google.profile && (
            <>
              <span>Everything is saved on this device only.</span>
              <button type="button" onClick={signInWithGoogle} className="font-semibold text-accent hover:underline">
                Sign in with Google to have it on your phone and your computer, with your Google Calendar
              </button>
            </>
          )}
          {google.error && <span className="text-danger">{google.error}</span>}
        </p>
      )}

      {/* Calendar */}
      <CalendarCard events={events} sources={calendarCategories} onAdd={data.addEvent} onDelete={data.removeEvent} />

      {/* Her email and phone (the text-message consent lives here) and the names she uses: out of the way until opened */}
      <details className="group">
        <summary className="cursor-pointer list-none text-sm font-medium text-tone-400 hover:text-fg [&::-webkit-details-marker]:hidden">
          <span className="group-open:hidden">Settings ›</span>
          <span className="hidden group-open:inline">Settings ⌄</span>
        </summary>
        <div className="mt-4">
          <NameList names={data.names} onAdd={data.addName} onRemove={data.removeName} myEmail={data.myEmail} onSetMyEmail={data.setMyEmail} myPhone={data.myPhone} onSetMyPhone={data.setMyPhone} />
        </div>
      </details>
    </section>
  )
}
