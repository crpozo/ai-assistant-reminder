#!/usr/bin/env bash
# Let another AWS account's CEO Assistant backend use this account's AI role (Bedrock + Polly),
# as described in cross-account-role.md. Undo with revoke-ai-access.sh. Safe to run again.
# Run it signed in to the account that holds the role.
# Usage: bash infra/scripts/grant-ai-access.sh <account-id-to-allow>
set -euo pipefail

GRANT="${1:?Usage: bash infra/scripts/grant-ai-access.sh <account-id-to-allow>}"
AI_ROLE="ceo-assistant-ai-access"

TRUST="$(aws iam get-role --role-name "$AI_ROLE" --query 'Role.AssumeRolePolicyDocument' --output json)"
NEW_TRUST="$(node -e '
const [doc, grant] = [JSON.parse(process.argv[1]), process.argv[2]]
const all = [].concat(doc.Statement)
const externalId = all.map((s) => s.Condition?.StringEquals?.["sts:ExternalId"]).find(Boolean)
if (!externalId) { console.error("The role trust policy has no external ID to reuse"); process.exit(1) }
if (all.some((s) => JSON.stringify(s.Principal ?? {}).includes(grant))) {
  console.error(`Account ${grant} already has access; nothing to change.`)
} else {
  all.push({
    Effect: "Allow",
    Principal: { AWS: `arn:aws:iam::${grant}:root` },
    Action: "sts:AssumeRole",
    Condition: {
      StringEquals: { "sts:ExternalId": externalId },
      ArnLike: {
        "aws:PrincipalArn": [`arn:aws:iam::${grant}:role/CeoAssistant-ApiFn*`, `arn:aws:iam::${grant}:role/*AccountFullAccessRole*`],
      },
    },
  })
}
doc.Statement = all
console.log(JSON.stringify(doc))' "$TRUST" "$GRANT")"

aws iam update-assume-role-policy --role-name "$AI_ROLE" --policy-document "$NEW_TRUST"
echo "Done: account $GRANT can use $AI_ROLE."
