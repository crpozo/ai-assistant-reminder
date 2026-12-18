import ContactList from './ContactList.jsx'
import PhoneConsent from './PhoneConsent.jsx'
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

      {/* Contacts: people she sends reminders to, under the calendar, open (she can hide it) */}
      <ContactList names={data.names} onAdd={data.addName} onRemove={data.removeName} />

      {/* Her own phone for reminders by text message, with the consent wording */}
      <PhoneConsent myPhone={data.myPhone} onSetMyPhone={data.setMyPhone} />

    </section>
  )
}
