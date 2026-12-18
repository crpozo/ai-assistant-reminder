# CEO Assistant — infrastructure (AWS CDK)

Everything runs in AWS account **<APP_ACCOUNT_ID>**, region **us-east-2 (Ohio)**.
The organization's SCP only allows full service use in us-east-2.

There is **one live app: https://heyreminders.com**. `publish-web` (by hand or from GitHub Actions)
publishes only from the AWS account behind that address, and reports success only once the site
serves the new build. `SITE_URL=""` skips both checks, for an account that has no domain yet.

| Piece | Service |
|---|---|
| Web app | AWS Amplify Hosting (S3 + CloudFront later, once the account is verified) |
| Login | Cognito user pool (invite-only) |
| API | API Gateway HTTP API + one Lambda (Node.js 22, arm64) |
| Data | DynamoDB on-demand (`pk` = `USER#<sub>`, `sk` = `TASK#<id>`) |
| API keys | SSM Parameter Store SecureString under `/ceo-assistant/` |
| Model + voice | Amazon Nova 2 Lite (Bedrock, Ergo as backup) + Polly generative, borrowed from account <AI_ACCOUNT_ID> via role `ceo-assistant-ai-access` until this account gets Bedrock access. Settings in `config.local.json` → `ai` |
| Speech to text | Amazon Transcribe streaming (US Spanish model, also writes English) with custom vocabulary `ceo-assistant-es` (`scripts/vocabulary.sh`); the Lambda signs a 5-minute WebSocket URL at `POST /listen` |
| Cost alert | AWS Budgets, emails `<BUDGET_ALERT_EMAIL>` |

## Prerequisites

Copy `config.example.json` to `config.local.json` (ignored by Git) and fill in the account IDs,
the budget alert email and the AI role. On a machine without that file, `npm run recover-config` rebuilds it from the template of the
deployed stack, custom domains and mail sender included (check with `npm run diff` before any deploy). The AWS CLI profile is `future-unicorn` by default
(`AWS_PROFILE_NAME` overrides it in `publish-web`).

```powershell
aws login --profile future-unicorn --region us-east-2
cd infra
npm install
```

## Move everything to another AWS account

Signed in to the target account in AWS CloudShell (it must be the account that holds the
`ceo-assistant-ai-access` role), from the repo root:

```bash
bash infra/scripts/migrate-account.sh <budget-alert-email>
```

It writes `config.local.json`, deploys the stack, publishes the web app and creates the role for
automatic publishing. Data and users are not copied from the old account.

That leaves a **second copy** of the app at its own `amplifyapp.com` address; people keep using the
old one until the domain moves. Finish the move (the domain in Amplify > Custom domains, `domains`
in the new `config.local.json` + `npm run deploy`, the users, then the GitHub variable
`AWS_DEPLOY_ROLE_ARN`) and delete the old account's `CeoAssistant` stack, or delete the new one.
Don't keep both.

## Deploy / update

```powershell
npm run deploy        # deploys the stack (API, auth, data, Amplify app)
npm run publish-web   # builds the frontend and publishes it to Amplify
npm run diff          # preview changes
```

The web app is live at the `AmplifyUrl` output (https://main.<AMPLIFY_APP_ID>.amplifyapp.com).
`publish-web` also writes `/config.json` with the API URL and Cognito IDs.

### Automatic publishing (GitHub Actions)

Every push to `main` that touches the web app runs `.github/workflows/deploy-web.yml`, which
builds the frontend and publishes it to Amplify (about 2 minutes). It signs in to AWS with
short-lived credentials (OIDC role `ceo-assistant-web-deploy`, limited to publishing this Amplify
branch); no AWS keys are stored in GitHub.
The run fails, publishing nothing, if the role belongs to an account other than the one behind
https://heyreminders.com.

Every push to `main` that touches the server (`infra/lambda`, `infra/lib`, `infra/bin`) runs
`.github/workflows/deploy-server.yml`, which deploys it with CDK and then checks that the live
API answers. It needs no `config.local.json`: it reads the settings from the template of the
deployed stack (`scripts/deployed.mjs`), so they stay as they are; changing a setting (a domain,
the model, the mail sender) is still a manual `npm run deploy`. Only changes to the functions'
code go out on their own. Anything else stops the run, deploying nothing, unless the commit
message contains `[deploy-infra]`; `[dry-run]` only lists what would change.

One-time setup, in the account that hosts the live site:

1. In AWS CloudShell (or locally with AWS credentials), run
   `bash scripts/setup-github-deploy.sh <AmplifyAppId>`. It creates the role and prints its ARN.
   Without a command line: CloudFormation console (us-east-2) > Create stack > upload
   `github-deploy-role.yml`, and copy `RoleArn` from the stack's Outputs. Only this template
   (parameter `ServerDeploys: yes`) lets GitHub deploy the server too: through the CDK bootstrap
   roles it can then change the account's infrastructure, not just publish the web app.
2. In GitHub: Settings > Secrets and variables > Actions > Variables, set `AWS_DEPLOY_ROLE_ARN`
   to that ARN. Saved as a secret of the same name instead, it stays out of the public run logs.

Web hosting (S3 + CloudFront) is off by default because the account isn't verified for
CloudFront yet. Once AWS verifies it:

```powershell
npx cdk deploy --profile future-unicorn -c withSite=true --outputs-file cdk-outputs.json
```

Stack outputs (site URL, API URL, Cognito IDs) are written to `cdk-outputs.json`, and the
web app also receives them at runtime in `/config.json`.

## Store third-party API keys (never in code or chat)

CloudFormation can't create SecureString parameters, so add them once by hand:

```powershell
aws ssm put-parameter --profile future-unicorn --region us-east-2 --type SecureString --name /ceo-assistant/anthropic-api-key --value "<key>"
aws ssm put-parameter --profile future-unicorn --region us-east-2 --type SecureString --name /ceo-assistant/voice-api-key --value "<key>"
```

## Google sign-in and Google Calendar

She signs in with Google; her calendar is then her Google Calendar, the same on every device. The code is
in `lambda/google.ts`. Her Google refresh token is stored in the table encrypted with the stack's KMS key;
the browser only holds a session token of this app.

Set it up once in Google Cloud Console (in her Google Workspace organisation if possible, as an **Internal**
app: no Google verification and tokens that don't expire; an External app in Testing expires them every 7 days):

1. Create a project and enable **Google Calendar API**.
2. OAuth consent screen: scopes `openid`, `email`, `profile` and `.../auth/calendar.events`.
3. Credentials → OAuth client ID → Web application. Authorized redirect URI: `https://<domain>/google/callback/`
   (with the trailing slash) when the web app has a custom domain (the first of `domains`): Google's sign-in
   page then names that domain. Without a custom domain: `<ApiUrl>/google/callback` (`ApiUrl` is in the stack outputs).
4. Store the client id and secret (type the values yourself; never in code or chat):

```powershell
aws ssm put-parameter --profile future-unicorn --region us-east-2 --type SecureString --name /ceo-assistant/google-client-id --value "<client id>"
aws ssm put-parameter --profile future-unicorn --region us-east-2 --type SecureString --name /ceo-assistant/google-client-secret --value "<client secret>"
```

Until both parameters exist the Google routes answer 503 and the rest of the app works as before.

## Create the user (invite-only)

```powershell
aws cognito-idp admin-create-user --profile future-unicorn --region us-east-2 --user-pool-id <UserPoolId> --username <email> --user-attributes Name=email,Value=<email> Name=email_verified,Value=true
```

Cognito emails a temporary password; the first sign-in asks for a new one.

## API

| Route | Auth |
|---|---|
| `GET /health` | public |
| `POST /chat` | public for the demo, throttled to 1 req/s (burst 5). Amazon Ergo writes the reply (falls back to the client's prepared text), Polly (voice Ruth) speaks it |
| `GET /google/start`, `GET /google/callback`, `POST /google/session`, `POST /google/signout` | public: the Google sign-in flow |
| `GET /me`, `GET /calendar/events`, `POST /calendar/events`, `DELETE /calendar/events/{id}` | the app's session token (`Authorization: Bearer`), from Google sign-in |
| `GET /tasks`, `POST /tasks` | Cognito JWT |
| `PATCH /tasks/{id}`, `DELETE /tasks/{id}` | Cognito JWT |

## Costs

About $0–2/month at pilot volume (free tier covers Lambda, API Gateway, DynamoDB, CloudFront,
Cognito). The budget is $40 in December 2026 because it includes the $29 Business Support+ charge;
lower `monthlyBudgetUsd` in `config.local.json` to 5 once support is back to Basic.

## Tear down

```powershell
npm run destroy
```

The DynamoDB table and Cognito user pool are retained on purpose (user data); delete them by hand
if you really want them gone.
