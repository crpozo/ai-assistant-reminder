import { MailIcon } from './Icons.jsx'
import { ghostBtn, inputClass, primaryBtn } from './forms.js'

/**
 * The email Pamina drafted, on screen for review. Every field can be corrected by hand;
 * nothing is sent until "Send" (or a spoken "send it").
 */
export default function EmailDraft({ draft, onChange, onSend, onDiscard }) {
  const { to = '', toName = '', subject = '', body = '', status = 'draft', error = '' } = draft
  const sending = status === 'sending'
  const set = (field) => (e) => onChange({ [field]: e.target.value, error: '' })

  return (
    <form
      className="rounded-2xl border border-cyan-400/30 bg-card p-3.5 shadow-card"
      onSubmit={(e) => {
        e.preventDefault()
        onSend()
      }}
    >
      <p className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-fg">
        <MailIcon width={16} height={16} className="text-accent" />
        Email draft{toName ? ` · ${toName}` : ''}
      </p>
      <div className="flex flex-col gap-2">
        <input
          type="email"
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          className={inputClass}
          placeholder="To: name@example.com"
          aria-label="To"
          value={to}
          onChange={set('to')}
          required
        />
        <input className={inputClass} placeholder="Subject" aria-label="Subject" value={subject} onChange={set('subject')} required />
        <textarea className={`${inputClass} min-h-24 resize-y`} rows={4} placeholder="Message" aria-label="Message" value={body} onChange={set('body')} required />
      </div>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className={ghostBtn} onClick={onDiscard} disabled={sending}>
          Discard
        </button>
        <button type="submit" className={primaryBtn} disabled={sending}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
    </form>
  )
}
