// Sends an email the user reviewed and confirmed in the app, with Amazon SES.
// While SES is in sandbox mode it only delivers to verified addresses, which also keeps this
// public endpoint from being used to send mail to anyone else.
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2'

const FROM = process.env.MAIL_FROM // verified sender, e.g. "Pamina <assistant@example.com>"
const REPLY_TO = process.env.MAIL_REPLY_TO
const ses = new SESv2Client({})
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i

export class MailError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message)
  }
}

const html = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
/** The same text for mail apps that show formatted email: its long address is a button. */
export function withButton(body: string, link: { url: string; label: string }): string {
  const button = `<a href="${html(link.url)}" style="display:inline-block;padding:12px 20px;border-radius:22px;background:#0e7490;color:#ffffff;text-decoration:none;font-weight:600">${html(link.label)}</a>`
  return `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5">${body.split(link.url).map(html).join(button).replace(/\n/g, '<br>')}</div>`
}

/** link: an address in the body, shown as a button where the mail app can. */
export async function sendMail({ to, subject, body, link }: { to?: string; subject?: string; body?: string; link?: { url: string; label: string } }): Promise<{ id: string }> {
  if (!FROM) throw new MailError('Email is not set up yet', 503)
  const address = (to ?? '').trim().toLowerCase()
  if (!EMAIL.test(address)) throw new MailError('The recipient address is not valid')
  if (!subject?.trim()) throw new MailError('The email needs a subject')
  if (!body?.trim()) throw new MailError('The email is empty')
  try {
    const res = await ses.send(
      new SendEmailCommand({
        FromEmailAddress: FROM,
        Destination: { ToAddresses: [address] },
        ...(REPLY_TO ? { ReplyToAddresses: [REPLY_TO] } : {}),
        Content: {
          Simple: {
            Subject: { Data: subject.trim().slice(0, 150), Charset: 'UTF-8' },
            Body: { Text: { Data: body.trim().slice(0, 5000), Charset: 'UTF-8' }, ...(link ? { Html: { Data: withButton(body.trim(), link), Charset: 'UTF-8' } } : {}) },
          },
        },
      })
    )
    return { id: res.MessageId ?? '' }
  } catch (err) {
    const e = err as Error
    console.warn('SES send failed', { name: e.name, message: e.message })
    // Sandbox: the recipient isn't verified
    if (/not verified/i.test(e.message)) throw new MailError(`${address} isn't approved to receive emails yet`, 403)
    throw new MailError('The email could not be sent', 502)
  }
}
