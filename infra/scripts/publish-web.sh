#!/usr/bin/env bash
# Build the web app and publish it to Amplify Hosting (manual deployment, no Git).
# Usage (from infra/): npm run publish-web
# Needs cdk-outputs.json from a previous `npm run deploy`.
set -euo pipefail

PROFILE="${AWS_PROFILE_NAME:-future-unicorn}"
REGION="us-east-2"
BRANCH="main"
INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ROOT_DIR="$(cd "$INFRA_DIR/.." && pwd)"
OUTPUTS="$INFRA_DIR/cdk-outputs.json"
ZIP="$INFRA_DIR/cdk.out/site.zip"

[ -f "$OUTPUTS" ] || { echo "Missing $OUTPUTS - run 'npm run deploy' first." >&2; exit 1; }
out() { node -p "require(process.argv[1]).CeoAssistant.$1" "$OUTPUTS"; }
APP_ID="$(out AmplifyAppId | tr -d '\r')"

echo "Building frontend..."
npm --prefix "$ROOT_DIR" run build --silent

# Runtime config the app can fetch at /config.json
node -e '
const o = require(process.argv[1]).CeoAssistant
require("fs").writeFileSync(process.argv[2], JSON.stringify({
  region: "us-east-2", apiUrl: o.ApiUrl, userPoolId: o.UserPoolId, userPoolClientId: o.UserPoolClientId,
}, null, 2))' "$OUTPUTS" "$ROOT_DIR/dist/config.json"

echo "Packaging..."
mkdir -p "$(dirname "$ZIP")"
rm -f "$ZIP"
# Files must sit at the zip root with forward-slash paths
# Use bsdtar (Windows' built-in tar.exe, or macOS tar): GNU tar can't write zip files.
TAR="tar"; [ -x /c/Windows/System32/tar.exe ] && TAR="/c/Windows/System32/tar.exe"
(cd "$ROOT_DIR/dist" && "$TAR" -a -cf ../infra/cdk.out/site.zip $(ls -A))

echo "Uploading to Amplify app $APP_ID ($BRANCH)..."
# tr strips the \r that the AWS CLI adds on Windows
read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" \
  --profile "$PROFILE" --region "$REGION" --query '[jobId, zipUploadUrl]' --output text | tr -d '\r')
curl -sSf -X PUT -H "Content-Type: application/zip" --upload-file "$ZIP" "$UPLOAD_URL" -o /dev/null
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" \
  --profile "$PROFILE" --region "$REGION" --output text --query 'jobSummary.status' >/dev/null

for _ in $(seq 1 60); do
  STATUS="$(aws amplify get-job --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" \
    --profile "$PROFILE" --region "$REGION" --query 'job.summary.status' --output text | tr -d '\r')"
  case "$STATUS" in
    SUCCEED) echo "Published: $(out AmplifyUrl)"; exit 0 ;;
    FAILED|CANCELLED) echo "Deployment $JOB_ID $STATUS" >&2; exit 1 ;;
  esac
  sleep 5
done
echo "Timed out waiting for deployment $JOB_ID" >&2; exit 1
