#!/usr/bin/env bash
# Rebuild infra/config.local.json from the deployed stack, for a machine that doesn't have it:
# AI role, mail sender, custom domains and budget, as the server that is live was built.
# Usage (from infra/): npm run recover-config    then check with: npm run diff
set -euo pipefail

PROFILE="${AWS_PROFILE_NAME-future-unicorn}"
REGION="us-east-2"
STACK="CeoAssistant"
INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="$INFRA_DIR/config.local.json"
AWS_ARGS=()
[ -n "$PROFILE" ] && AWS_ARGS+=(--profile "$PROFILE")

[ -f "$CONFIG" ] && { echo "$CONFIG already exists - not overwriting it." >&2; exit 1; }

ACCOUNT="$(aws sts get-caller-identity "${AWS_ARGS[@]}" --query Account --output text | tr -d '\r')"
TEMPLATE="$(mktemp)"
trap 'rm -f "$TEMPLATE"' EXIT
aws cloudformation get-template "${AWS_ARGS[@]}" --region "$REGION" --stack-name "$STACK" \
  --query TemplateBody --output json > "$TEMPLATE"
node "$INFRA_DIR/scripts/deployed.mjs" config "$TEMPLATE" "$ACCOUNT" "$REGION"

echo "Run 'npm run diff' to confirm it matches what is deployed."
