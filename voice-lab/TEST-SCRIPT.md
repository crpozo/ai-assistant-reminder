# Pamina test script

A conversation of about 10 minutes that goes through everything Pamina can do. Say it in order, with the microphone
on the whole time, and mark anything that does not go as the right-hand column says.

## Before you start

- On the Dashboard, under "Names and emails", add a contact with an email (for example `Carlos Mendoza` and
  `carlos@example.com`) and a name that is hard to hear (for example `Helixona`).
- Under "Your email", type your own address.
- To save a diagnostics file if something fails, open the app with `?diag=1` at the end of the address.
- Speak at a normal pace and wait for her to finish, except where the script says to interrupt.

## 1. Greeting and schedule

| Say | What should happen |
|---|---|
| "Hi Pamina, how are you?" | One short sentence. She does not recite the schedule. |
| "What can you do?" | A summary in two or three sentences. |
| "What do I have today?" | She reads today's events and reminders, or says there is nothing. |

## 2. Meetings (without saying morning or afternoon)

| Say | What should happen |
|---|---|
| "Schedule a meeting with the sales team tomorrow at ten." | Tomorrow 10 to 11 AM, no question back. |
| "Put a meeting with Carlos on Monday at three." | Monday 3 PM, written as "Carlos Mendoza". |
| "Schedule dinner with my husband on Saturday at eight." | Saturday 8 PM. |
| "Lunch with Peter tomorrow at one." | Tomorrow 1 to 2 PM. |
| "Move the sales meeting to eleven." | The meeting is now 11 to 12; there is only one. |
| "Cancel the lunch with Peter." | It is removed from the calendar. |

## 3. Reminders

| Say | What should happen |
|---|---|
| "Remind me to call John at five." | Today at 5 PM (if that has passed, the next time it is five). |
| "Remind me in half an hour to check my email." | A normal reminder in 30 minutes. She does not ask for your address. |
| "Remind me on Friday at nine in the morning to pay the electricity bill." | Friday, 9 AM. |
| "No, make it eleven." | The same reminder moves to 11; the 9 AM one is gone. |
| "Remind me about the sales meeting." | She asks what time, or sets it before the meeting. This is the only acceptable question in this block. |
| "Remind me tomorrow at nine… (pause two seconds) …that I have to pay the credit card." | She waits for you to finish and saves one complete reminder. |

## 4. Tasks

| Say | What should happen |
|---|---|
| "Add a task: review the lease contract." | Added, with no question about priority or date. |
| "Call my mom." | Adds the task "Call my mom". She does not ask whether it is a task or a reminder. |
| "I have to send the proposal to Helixona on Friday." | A task for Friday, with "Helixona" spelled correctly. |
| "I already reviewed the contract." | That task is marked done. |
| "Delete the proposal task." | It is removed. |

## 5. Emails

| Say | What should happen |
|---|---|
| "Send an email to Carlos Mendoza saying I'm running ten minutes late." | A draft appears with his address. On screen the address is written (`carlos@example.com`); her voice says it ("carlos at example dot com"). She asks whether to send it. |
| "Yes, send it." | She sends it and says so. |
| "Write an email to ana at example dot com. The subject is Monday's meeting." | A draft to `ana@example.com`, written that way on screen. |
| "No, it's dot net, not dot com." | Only the address changes. |
| "Discard it." | The draft is removed. |
| "Remind me by email tomorrow at eight in the morning about the board meeting." | She reads back the reminder, the time and your address (written on screen) and asks you to confirm. |
| "Yes." | Saved as an email reminder. |

## 6. Timer and memory

| Say | What should happen |
|---|---|
| "Set a timer for one minute." | The countdown starts and she tells you when it ends. |
| "Remember that I prefer meetings after ten." | Saved to memory. |
| "What do you know about me?" | She mentions that preference. |

## 7. Spanish and switching languages

| Say | What should happen |
|---|---|
| "Recuérdame llamar al dentista mañana a las tres de la tarde." | She answers in Spanish and saves it for tomorrow at 3 PM. |
| "¿Qué tengo mañana?" | She reads it in Spanish. |
| "Thanks. What do I have on Monday?" | She goes back to English. |

## 8. Interruptions and voice control

| Do | What should happen |
|---|---|
| Ask "What do I have this week?" and, while she answers, say "stop". | She goes quiet at once and keeps listening. |
| Ask again and, while she answers, say "actually, just tell me about tomorrow". | She stops and answers the new request. |
| "Stay quiet for five minutes." | A short confirmation, and she does not answer what she hears. |
| "Pamina, are you still there?" | She leaves quiet mode and answers. |
| "Answer with text only." | She stops speaking; replies appear on screen only. |
| "Speak again." | Her voice is back. |

## 9. What she cannot do

| Say | What should happen |
|---|---|
| "Can you send a text message?" | She says she cannot send SMS (not integrated yet). |
| "What's the weather today?" | She says she has no internet access. |
| "Mark the buy milk task as done." (it does not exist) | She says she cannot find it. She does not pretend it was marked. |

## 10. Goodbye

| Say | What should happen |
|---|---|
| "That's all, thank you. Goodbye." | She says goodbye, hangs up, and "Call ended" appears. |

## What to write down if something fails

- The exact sentence you said and what appeared written (to tell mishearing from misunderstanding).
- Whether it stayed on "Listening…" or "Thinking…", and for how long.
- The device and the browser.
- The diagnostics file, if you opened the app with `?diag=1`.

## Reference times

From the end of your sentence to the start of her voice: 3 to 4 seconds in the lab. If it goes over 6 seconds several
times in a row, write it down.
