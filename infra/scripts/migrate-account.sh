#!/usr/bin/env bash
# Deploy the whole CEO Assistant in the AWS account you are signed in to (for example, to move it
# out of the original app account). Meant for AWS CloudShell; needs admin credentials, no profile.
# Safe to run again after a failure. It does NOT copy data or users from the old account.
# Usage (from the repo root): bash infra/scripts/migrate-account.sh <budget-alert-email> [monthly-budget-usd]
set -euo pipefail

ALERT_EMAIL="${1:?Usage: bash infra/scripts/migrate-account.sh <budget-alert-email> [monthly-budget-usd]}"
BUDGET_USD="${2:-20}"
REGION="us-east-2"
AI_ROLE="ceo-assistant-ai-access"
VOCABULARY="ceo-assistant-es"
INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ROOT_DIR="$(cd "$INFRA_DIR/.." && pwd)"
CONFIG="$INFRA_DIR/config.local.json"
OUTPUTS="$INFRA_DIR/cdk-outputs.json"
export AWS_PROFILE_NAME="" AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"

ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
echo "== Deploying CEO Assistant in account $ACCOUNT ($REGION) =="

# 1. The AI role (Bedrock + Polly) already lives in this account: let this account's backend use it too.
TRUST="$(aws iam get-role --role-name "$AI_ROLE" --query 'Role.AssumeRolePolicyDocument' --output json 2>/dev/null)" || {
  echo "Role $AI_ROLE not found in account $ACCOUNT: this script expects the account that runs the models." >&2
  exit 1
}
EXTERNAL_ID="$(node -e '
const doc = JSON.parse(process.argv[1])
const id = [].concat(doc.Statement).map((s) => s.Condition?.StringEquals?.["sts:ExternalId"]).find(Boolean)
if (!id) { console.error("The role trust policy has no external ID"); process.exit(1) }
console.log(id)' "$TRUST")"
NEW_TRUST="$(node -e '
const [doc, account, externalId] = [JSON.parse(process.argv[1]), process.argv[2], process.argv[3]]
const principal = `arn:aws:iam::${account}:root`
doc.Statement = [].concat(doc.Statement)
if (!doc.Statement.some((s) => [].concat(s.Principal?.AWS ?? []).some((p) => p === principal || p === account))) {
  doc.Statement.push({
    Effect: "Allow",
    Principal: { AWS: principal },
    Action: "sts:AssumeRole",
    Condition: {
      StringEquals: { "sts:ExternalId": externalId },
      ArnLike: { "aws:PrincipalArn": `arn:aws:iam::${account}:role/CeoAssistant-ApiFn*` },
    },
  })
}
console.log(JSON.stringify(doc))' "$TRUST" "$ACCOUNT" "$EXTERNAL_ID")"
aws iam update-assume-role-policy --role-name "$AI_ROLE" --policy-document "$NEW_TRUST"
echo "AI role: this account's backend can now use it (the old account keeps its access for now)."

# 2. Account settings for CDK (never committed)
if [ ! -f "$CONFIG" ]; then
  node -e '
const [file, account, region, alertEmail, budget, role, externalId] = process.argv.slice(1)
const config = {
  account, region, alertEmail, monthlyBudgetUsd: Number(budget),
  ai: { roleArn: `arn:aws:iam::${account}:role/${role}`, externalId, voiceId: "Ruth", modelId: "us.amazon.nova-2-lite-v1:0" },
}
require("fs").writeFileSync(file, JSON.stringify(config, null, 2) + "\n")' \
    "$CONFIG" "$ACCOUNT" "$REGION" "$ALERT_EMAIL" "$BUDGET_USD" "$AI_ROLE" "$EXTERNAL_ID"
  echo "Wrote $CONFIG"
fi

# 3. Backend: API, login, data, Amplify app
echo "Installing dependencies..."
npm --prefix "$ROOT_DIR" ci --silent
npm --prefix "$INFRA_DIR" ci --silent
cd "$INFRA_DIR"
npx cdk bootstrap "aws://$ACCOUNT/$REGION"
npx cdk deploy --require-approval never --outputs-file "$OUTPUTS"

# 4. Speech-to-text vocabulary (same words as scripts/vocabulary.sh)
if ! aws transcribe get-vocabulary --region "$REGION" --vocabulary-name "$VOCABULARY" >/dev/null 2>&1; then
  aws transcribe create-vocabulary --region "$REGION" --vocabulary-name "$VOCABULARY" --language-code es-US \
    --phrases Pamina board meeting meetings call calls deadline follow-up email emails pitch deck CEO CFO investors startup dashboard feedback update check-in Zoom Slack >/dev/null
  echo "Created the Transcribe vocabulary (ready in a few minutes)."
fi

# 5. Web app, then let GitHub Actions publish it from now on
# (SITE_URL empty: this account's app isn't behind the live domain yet)
SITE_URL="" bash "$INFRA_DIR/scripts/publish-web.sh"
out() { node -p "require(process.argv[1]).CeoAssistant.$1" "$OUTPUTS"; }
bash "$INFRA_DIR/scripts/setup-github-deploy.sh" "$(out AmplifyAppId)"

echo
echo "== Done =="
echo "Web app:   $(out AmplifyUrl)"
echo "This is a second copy of the app until the move is finished: point the domain here (Amplify > Custom"
echo "domains, and \"domains\" in config.local.json + cdk deploy), then delete the old account's stack."
echo "Only then save the role ARN above as the GitHub variable AWS_DEPLOY_ROLE_ARN, and invite each user:"
echo "aws cognito-idp admin-create-user --region $REGION --user-pool-id $(out UserPoolId) --username <email> --user-attributes Name=email,Value=<email> Name=email_verified,Value=true"
