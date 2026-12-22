// The phone app asks before anything she says reaches an AI service (Apple's guideline 5.1.2). Asked once per phone.
import { isPhoneApp } from './google.js'

export const AI_KEY = 'ceo-assistant:ai-allowed'
let now = false // storage blocked: allowed for this visit
export const aiAllowed = () => {
  try {
    return now || !isPhoneApp() || localStorage.getItem(AI_KEY) === '1'
  } catch {
    return now
  }
}
export function allowAi() {
  now = true
  try {
    localStorage.setItem(AI_KEY, '1')
  } catch {
    // asked again next time
  }
}
