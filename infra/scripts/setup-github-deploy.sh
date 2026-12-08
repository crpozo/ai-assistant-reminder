#!/usr/bin/env bash
# One-time setup: let GitHub Actions publish the web app to Amplify from this repo's main branch.
# Creates the account's GitHub OIDC provider (if missing) and a role that can only publish the
# Amplify branch. Safe to run again. Run it in AWS CloudShell, or locally with AWS credentials.
# Usage: bash setup-github-deploy.sh <amplify-app-id>
set -euo pipefail

APP_ID="${1:?Usage: bash setup-github-deploy.sh <amplify-app-id>}"
REPO="${GITHUB_REPO:-crpozo/ai-assistant-reminder}"
REGION="us-east-2"
BRANCH="main"
STACK="CeoAssistant"
ROLE="ceo-assistant-web-deploy"

ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
if ! APP_NAME="$(aws amplify get-app --app-id "$APP_ID" --region "$REGION" --query app.name --output text 2>&1)"; then
  echo "$APP_NAME" >&2
  echo "Could not read Amplify app $APP_ID in account $ACCOUNT ($REGION). If the error above is NotFound, sign in to the account that hosts the app." >&2
  exit 1
fi
echo "Found Amplify app '$APP_NAME' in account $ACCOUNT."

PROVIDER="arn:aws:iam::$ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
if ! aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$PROVIDER" >/dev/null 2>&1; then
  aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com \
    --client-id-list sts.amazonaws.com >/dev/null
  echo "Created the GitHub OIDC provider."
fi

# GitHub names the repository in the token either as owner/name or, in the newer format, as
# owner@<owner id>/name@<repo id>. Trust exactly those two subjects for the main branch.
IDS="$(curl -fsSL "https://api.github.com/repos/$REPO" | node -e '
let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { const r = JSON.parse(s); console.log(r.owner.id + " " + r.id) })')" || {
  echo "Could not read $REPO from the GitHub API (is the repository public and the name right?)." >&2
  exit 1
}
read -r OWNER_ID REPO_ID <<<"$IDS"
SUB_OLD="repo:$REPO:ref:refs/heads/$BRANCH"
SUB_NEW="repo:${REPO%%/*}@$OWNER_ID/${REPO#*/}@$REPO_ID:ref:refs/heads/$BRANCH"

TRUST="$(cat <<JSON
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"$PROVIDER"},
"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{
"token.actions.githubusercontent.com:aud":"sts.amazonaws.com",
"token.actions.githubusercontent.com:sub":["$SUB_OLD","$SUB_NEW"]}}}]}
JSON
)"
BRANCH_ARN="arn:aws:amplify:$REGION:$ACCOUNT:apps/$APP_ID/branches/$BRANCH"
POLICY="$(cat <<JSON
{"Version":"2012-10-17","Statement":[
{"Effect":"Allow","Action":["amplify:CreateDeployment","amplify:StartDeployment","amplify:GetJob"],
"Resource":["$BRANCH_ARN","$BRANCH_ARN/*"]},
{"Effect":"Allow","Action":"cloudformation:DescribeStacks",
"Resource":"arn:aws:cloudformation:$REGION:$ACCOUNT:stack/$STACK/*"}]}
JSON
)"

if aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam update-assume-role-policy --role-name "$ROLE" --policy-document "$TRUST"
else
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document "$TRUST" \
    --description "GitHub Actions: publish the CEO Assistant web app to Amplify" >/dev/null
fi
aws iam put-role-policy --role-name "$ROLE" --policy-name publish-web --policy-document "$POLICY"

echo
echo "Done. Save this as the GitHub repository variable AWS_DEPLOY_ROLE_ARN:"
echo "arn:aws:iam::$ACCOUNT:role/$ROLE"
