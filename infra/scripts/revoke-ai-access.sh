#!/usr/bin/env bash
# Stop another AWS account from using this account's AI role (Bedrock + Polly). This account's
# own backend keeps (or gets) access. Run it signed in to the account that holds the role.
# Sessions the other account already opened keep working until they expire (at most 1 hour).
# Usage: bash infra/scripts/revoke-ai-access.sh <account-id-to-remove>
set -euo pipefail

REVOKE="${1:?Usage: bash infra/scripts/revoke-ai-access.sh <account-id-to-remove>}"
AI_ROLE="ceo-assistant-ai-access"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
[ "$REVOKE" != "$ACCOUNT" ] || { echo "$REVOKE is the account you are signed in to." >&2; exit 1; }

TRUST="$(aws iam get-role --role-name "$AI_ROLE" --query 'Role.AssumeRolePolicyDocument' --output json)"
BACKUP="$HOME/$AI_ROLE-trust-before-revoke-$(date +%Y%m%d-%H%M%S).json"
echo "$TRUST" > "$BACKUP"

NEW_TRUST="$(node -e '
const [doc, account, revoke] = [JSON.parse(process.argv[1]), process.argv[2], process.argv[3]]
const all = [].concat(doc.Statement)
const mentions = (s, id) => JSON.stringify(s.Principal ?? {}).includes(id)
const externalId = all.map((s) => s.Condition?.StringEquals?.["sts:ExternalId"]).find(Boolean)
const kept = all.filter((s) => !mentions(s, revoke))
console.error(`Removing ${all.length - kept.length} statement(s) that trust account ${revoke}.`)
if (!kept.some((s) => mentions(s, account))) {
  kept.push({
    Effect: "Allow",
    Principal: { AWS: `arn:aws:iam::${account}:root` },
    Action: "sts:AssumeRole",
    Condition: {
      ...(externalId ? { StringEquals: { "sts:ExternalId": externalId } } : {}),
      ArnLike: { "aws:PrincipalArn": `arn:aws:iam::${account}:role/CeoAssistant-ApiFn*` },
    },
  })
}
doc.Statement = kept
console.log(JSON.stringify(doc))' "$TRUST" "$ACCOUNT" "$REVOKE")"

aws iam update-assume-role-policy --role-name "$AI_ROLE" --policy-document "$NEW_TRUST"
echo "Done: account $REVOKE can no longer use $AI_ROLE. Previous trust policy saved to $BACKUP"
