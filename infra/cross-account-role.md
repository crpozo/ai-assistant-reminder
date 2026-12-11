# Cross-account role for Bedrock (Amazon Ergo) and Polly

**Account that runs the models:** <AI_ACCOUNT_ID>
**Account that calls them:** <APP_ACCOUNT_ID> (the app account, CEO Assistant backend in us-east-2)

the app account can't use Bedrock yet (AWS new-account restriction, a support case), so its
Lambda borrows Bedrock and Polly from account <AI_ACCOUNT_ID> until AWS lifts the block (expected
around January 2027). Nothing else runs in <AI_ACCOUNT_ID>: no servers, databases or storage.

## What the admin creates in <AI_ACCOUNT_ID>

One IAM role. Suggested name: **`ceo-assistant-ai-access`**

### 1. Trust policy

Only two principals from the app account can assume it: the assistant's Lambda role, and the admin
role used for testing. An external ID guards against the confused-deputy problem.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<APP_ACCOUNT_ID>:root" },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": { "sts:ExternalId": "<EXTERNAL_ID>" },
        "ArnLike": {
          "aws:PrincipalArn": [
            "arn:aws:iam::<APP_ACCOUNT_ID>:role/CeoAssistant-ApiFn*",
            "arn:aws:iam::<APP_ACCOUNT_ID>:role/*AccountFullAccessRole*"
          ]
        }
      }
    }
  ]
}
```

### 2. Permissions policy

Only invoking Amazon Ergo and generating speech with Polly.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeAmazonErgo",
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      "Resource": [
        "arn:aws:bedrock:*:<AI_ACCOUNT_ID>:inference-profile/us.amazon.ergo-1.0",
        "arn:aws:bedrock:*::foundation-model/amazon.ergo-1.0"
      ]
    },
    {
      "Sid": "PollySpeech",
      "Effect": "Allow",
      "Action": ["polly:SynthesizeSpeech", "polly:DescribeVoices"],
      "Resource": "*"
    }
  ]
}
```

### 3. Send back

- The role ARN, e.g. `arn:aws:iam::<AI_ACCOUNT_ID>:role/ceo-assistant-ai-access`
- Confirmation that the account has no SCP blocking Bedrock or Polly in us-east-1 / us-east-2 /
  us-west-1 / us-west-2. The Ergo `us.` inference profile spreads calls across those regions.

### 4. Add Amazon Nova (faster replies, 2026-12-04)

Ergo takes 5–8 s per reply because it reasons first. Nova Micro / Lite answer in about 1 s.
This adds a second inline policy to the same role; the Ergo and Polly permissions stay as they are.
Run in a shell signed in to <AI_ACCOUNT_ID>, from the `infra/admin` folder:

```powershell
aws iam put-role-policy --role-name ceo-assistant-ai-access --policy-name nova-access --policy-document file://nova-policy.json
```

The policy is [admin/nova-policy.json](admin/nova-policy.json): `bedrock:InvokeModel` on the Nova Micro,
Nova Lite and Nova 2 Lite `us.` inference profiles and their foundation models. Nothing else.
Nova costs less than Ergo (Micro ≈ $0.04 / $0.14, Lite ≈ $0.06 / $0.24 per M input / output tokens).

## What it costs account <AI_ACCOUNT_ID>

Pay per use only, with no fixed monthly charge.

| Service | Price | Demo (≈50 requests) | Pilot month (1 user, ≈500 requests) |
|---|---|---|---|
| Bedrock, Amazon Ergo | $1 / M input tokens, $3 / M output tokens | < $0.10 | ≈ $1 |
| Polly, Generative voice | ≈ $30 / M characters | < $0.50 | ≈ $6 |
| **Total** | | **< $1** | **≈ $7** |

## How to remove it later

When the app account gets Bedrock access, delete the role `ceo-assistant-ai-access` in <AI_ACCOUNT_ID>.
The backend switches to its own account with a one-line config change.

## Text messages (SMS) for reminders

Reminders by text message go out from this same account with AWS End User Messaging (region
**us-east-1**), through the same role. Two things are needed here, and until both are in place the
assistant tells the user that text messages are not set up (nothing is promised or lost):

1. **A phone number that sends SMS**, in status *Active*, in us-east-1. For recipients in the United
   States that is a toll-free number with its registration approved (or a 10DLC number).
2. **This extra statement in the role's permissions policy:**

```json
{
  "Sid": "ReminderTextMessages",
  "Effect": "Allow",
  "Action": ["sms-voice:SendTextMessage", "sms-voice:DescribePhoneNumbers"],
  "Resource": "*"
}
```

### Step by step (AWS console of this account, region N. Virginia / us-east-1)

1. **Permission.** IAM → Roles → `ceo-assistant-ai-access` → Add permissions → Create inline policy →
   JSON → paste the statement above inside `"Statement": [ … ]` → name it `ReminderTextMessages`.
2. **Number.** AWS End User Messaging → SMS → Phone numbers → Request originator → United States →
   capability SMS → Toll-free → two-way off.
3. **Registration** (same wizard, or Registrations → Create → US toll-free number registration),
   associated with the number of step 2. Company name, address, tax ID, website and contact are the
   business's own. Suggested answers for the rest:
   - *Use case category:* Notifications (appointment reminders also fits).
   - *Monthly volume:* the lowest band that covers real use (1,000 is plenty to start).
   - *Use case details:* "Pamina is a personal assistant web app (heyreminders.com). A user asks the
     assistant to remind them of something at a day and time and chooses to receive it by text
     message. The app sends one short reminder text at that time to the user's own mobile number, or
     to a person the user added who agreed to receive reminders. No marketing or promotional content."
   - *Opt-in type:* Digital form (web form).
   - *Opt-in description:* "The user types their mobile number in the 'Your phone' field of the app's
     Dashboard. Under the field the app states: 'By saving your number you agree to receive the
     reminder text messages you ask Pamina for. Message and data rates may apply. Reply STOP to any
     message to stop them, or HELP for help.' No text is sent until the user asks the assistant for a
     reminder by text and confirms the number read back to them."
   - *Opt-in evidence:* a screenshot of that field on https://heyreminders.com/#/dashboard.
   - *Message sample:* "Reminder from Pamina: Call the bank. Reply STOP to opt out."
   - *Privacy policy and terms URLs:* required for new registrations; they must be pages published on
     the website that mention text messages (what is sent, STOP/HELP, that numbers are not shared).
4. **Out of the SMS sandbox.** While the account is in the sandbox it only texts verified numbers and
   spends at most 1 USD a month: Support Center → Service limit increase → AWS End User Messaging SMS
   → SMS Production Access, and Service Quotas → AWS End User Messaging → raise the monthly SMS spend.

To check from outside: `GET /health?sms=1` on the API answers `"sms": { "ready": true }` when both
are in place, or says which one is missing.

