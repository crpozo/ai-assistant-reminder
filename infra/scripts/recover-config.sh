#!/usr/bin/env bash
# Rebuild infra/config.local.json from the deployed stack, for a machine that doesn't have it.
# Usage (from infra/): npm run recover-config    then check with: npm run diff
set -euo pipefail

PROFILE="${AWS_PROFILE_NAME-future-unicorn}"
REGION="us-east-2"
STACK="CeoAssistant"
BUDGET="ceo-assistant-monthly"
INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="$INFRA_DIR/config.local.json"
AWS_ARGS=()
[ -n "$PROFILE" ] && AWS_ARGS+=(--profile "$PROFILE")

[ -f "$CONFIG" ] && { echo "$CONFIG already exists - not overwriting it." >&2; exit 1; }

ACCOUNT="$(aws sts get-caller-identity "${AWS_ARGS[@]}" --query Account --output text | tr -d '\r')"
FN="$(aws cloudformation describe-stack-resources "${AWS_ARGS[@]}" --region "$REGION" --stack-name "$STACK" \
  --query "StackResources[?ResourceType=='AWS::Lambda::Function' && starts_with(LogicalResourceId, 'ApiFn')].PhysicalResourceId | [0]" \
  --output text | tr -d '\r')"
ENV_JSON="$(aws lambda get-function-configuration "${AWS_ARGS[@]}" --region "$REGION" --function-name "$FN" \
  --query 'Environment.Variables' --output json)"
LIMIT="$(aws budgets describe-budget "${AWS_ARGS[@]}" --account-id "$ACCOUNT" --budget-name "$BUDGET" \
  --query 'Budget.BudgetLimit.Amount' --output text | tr -d '\r')"
EMAIL="$(aws budgets describe-subscribers-for-notification "${AWS_ARGS[@]}" --account-id "$ACCOUNT" --budget-name "$BUDGET" \
  --notification NotificationType=ACTUAL,ComparisonOperator=GREATER_THAN,Threshold=80,ThresholdType=PERCENTAGE \
  --query 'Subscribers[0].Address' --output text | tr -d '\r')"

# Custom domains and the mail sender aren't in the function's AI settings: read them from the API's
# allowed origins and the function, or the next deploy would lock the live site out of the API.
API_URL="$(aws cloudformation describe-stacks "${AWS_ARGS[@]}" --region "$REGION" --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue | [0]" --output text | tr -d '\r')"
ORIGINS="$(aws apigatewayv2 get-apis "${AWS_ARGS[@]}" --region "$REGION" \
  --query "Items[?ApiEndpoint=='$API_URL'].CorsConfiguration.AllowOrigins | [0]" --output json)"

node -e '
const [file, account, region, env, limit, email, origins] = process.argv.slice(1)
const e = JSON.parse(env)
const ai = { roleArn: e.AI_ROLE_ARN, externalId: e.AI_EXTERNAL_ID, voiceId: e.VOICE_ID, modelId: e.MODEL_ID }
if (e.TRANSCRIBE_VIA && e.TRANSCRIBE_VIA !== "self") ai.transcribeVia = e.TRANSCRIBE_VIA
const missing = Object.entries(ai).filter(([, v]) => !v).map(([k]) => k)
if (missing.length) { console.error("Missing in the deployed function: " + missing.join(", ")); process.exit(1) }
const config = { account, region, alertEmail: email, monthlyBudgetUsd: Number(limit), ai }
if (e.MAIL_FROM) config.mail = { from: e.MAIL_FROM, replyTo: e.MAIL_REPLY_TO ?? "" }
// Origins that are neither AWS addresses nor the local dev server are the custom domains (and their www)
const hosts = (JSON.parse(origins) ?? [])
  .filter((o) => o.startsWith("https://"))
  .map((o) => new URL(o).host)
  .filter((h) => !/\.(amplifyapp\.com|cloudfront\.net)$/.test(h))
const domains = hosts.filter((h) => !(h.startsWith("www.") && hosts.includes(h.slice(4))))
if (domains.length) config.domains = domains
require("fs").writeFileSync(file, JSON.stringify(config, null, 2) + "\n")
' "$CONFIG" "$ACCOUNT" "$REGION" "$ENV_JSON" "$LIMIT" "$EMAIL" "$ORIGINS"

echo "Wrote $CONFIG. Run 'npm run diff' to confirm it matches what is deployed."
