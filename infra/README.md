# CEO Assistant — infrastructure (AWS CDK)

Everything runs in AWS account **<APP_ACCOUNT_ID>**, region **us-east-2 (Ohio)**.
The organization's SCP only allows full service use in us-east-2.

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
the budget alert email and the AI role. On a machine without that file, `npm run recover-config` rebuilds it from the deployed stack
(check with `npm run diff`). The AWS CLI profile is `future-unicorn` by default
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

It writes `config.local.json`, deploys the stack, publishes the web app and sets up automatic
publishing. Data and users are not copied from the old account.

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
branch); no AWS keys are stored in GitHub. Backend changes under `infra/` still need `npm run deploy`.

One-time setup:

1. In AWS CloudShell (or locally with AWS credentials), run
   `bash scripts/setup-github-deploy.sh <AmplifyAppId>`. It creates the role and prints its ARN.
2. In GitHub: Settings > Secrets and variables > Actions > Variables, add `AWS_DEPLOY_ROLE_ARN`
   with that ARN.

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
