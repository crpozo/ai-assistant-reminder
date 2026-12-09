#!/usr/bin/env bash
# Build the web app and publish it to Amplify Hosting (manual deployment, no Git).
# Usage (from infra/): npm run publish-web
# Needs cdk-outputs.json from a previous `npm run deploy`.
# In CI (GitHub Actions) set AWS_PROFILE_NAME="" to use the credentials from the environment.
# There is one live app, at SITE_URL: the script publishes only from the AWS account behind it,
# and ends well only once the site serves the new build. For an account that has no domain yet
# (a first deploy, a move to another account), run it with SITE_URL="".
set -euo pipefail

SITE_URL="${SITE_URL-https://heyreminders.com}"

PROFILE="${AWS_PROFILE_NAME-future-unicorn}"
REGION="us-east-2"
AWS_ARGS=(--region "$REGION")
[ -n "$PROFILE" ] && AWS_ARGS+=(--profile "$PROFILE")
BRANCH="main"
INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ROOT_DIR="$(cd "$INFRA_DIR/.." && pwd)"
OUTPUTS="$INFRA_DIR/cdk-outputs.json"
ZIP="$INFRA_DIR/cdk.out/site.zip"

[ -f "$OUTPUTS" ] || { echo "Missing $OUTPUTS - run 'npm run deploy' first." >&2; exit 1; }
out() { node -p "require(process.argv[1]).CeoAssistant.$1" "$OUTPUTS"; }
APP_ID="$(out AmplifyAppId | tr -d '\r')"

# Is this account's app the one people use? Its API address must be the one the live site calls.
if [ -n "$SITE_URL" ]; then
  LIVE_API="$(curl -fsS --max-time 20 "$SITE_URL/config.json" 2>/dev/null | node -e '
let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { try { console.log(JSON.parse(s).apiUrl ?? "") } catch { process.exit(1) } })')" || {
    echo "Could not read $SITE_URL/config.json, so there is no way to tell if this is the right AWS account. Nothing was published." >&2
    exit 1
  }
  if [ "$LIVE_API" != "$(out ApiUrl | tr -d '\r')" ]; then
    echo "Stopped: the app in this AWS account ($(out AmplifyUrl | tr -d '\r')) is not the one behind $SITE_URL." >&2
    echo "Nothing was published. Sign in to the account that hosts $SITE_URL; for GitHub Actions, that is the" >&2
    echo "account whose role is saved in the repository variable AWS_DEPLOY_ROLE_ARN (see infra/README.md)." >&2
    exit 1
  fi
fi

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
if command -v zip >/dev/null; then
  (cd "$ROOT_DIR/dist" && zip -qr "$ZIP" .)
else
  # Use bsdtar (Windows' built-in tar.exe, or macOS tar): GNU tar can't write zip files.
  TAR="tar"; [ -x /c/Windows/System32/tar.exe ] && TAR="/c/Windows/System32/tar.exe"
  (cd "$ROOT_DIR/dist" && "$TAR" -a -cf ../infra/cdk.out/site.zip $(ls -A))
fi

echo "Uploading to Amplify app $APP_ID ($BRANCH)..."
# tr strips the \r that the AWS CLI adds on Windows
read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" \
  "${AWS_ARGS[@]}" --query '[jobId, zipUploadUrl]' --output text | tr -d '\r')
curl -sSf -X PUT -H "Content-Type: application/zip" --upload-file "$ZIP" "$UPLOAD_URL" -o /dev/null
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" \
  "${AWS_ARGS[@]}" --output text --query 'jobSummary.status' >/dev/null

for _ in $(seq 1 60); do
  STATUS="$(aws amplify get-job --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" \
    "${AWS_ARGS[@]}" --query 'job.summary.status' --output text | tr -d '\r')"
  case "$STATUS" in
    SUCCEED) echo "Published: $(out AmplifyUrl)"; break ;;
    FAILED|CANCELLED) echo "Deployment $JOB_ID $STATUS" >&2; exit 1 ;;
  esac
  sleep 5
done
[ "$STATUS" = SUCCEED ] || { echo "Timed out waiting for deployment $JOB_ID" >&2; exit 1; }
[ -n "$SITE_URL" ] || exit 0

# Done only when the site people open serves this build
BUNDLE="$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' "$ROOT_DIR/dist/index.html" | head -1 || true)"
[ -n "$BUNDLE" ] || { echo "Could not find the app script in dist/index.html to check $SITE_URL" >&2; exit 1; }
for _ in $(seq 1 36); do
  PAGE="$(curl -fsS --max-time 20 "$SITE_URL/?v=$JOB_ID-$RANDOM" 2>/dev/null || true)"
  case "$PAGE" in *"$BUNDLE"*) echo "Live: $SITE_URL serves this build ($BUNDLE)"; exit 0 ;; esac
  sleep 5
done
echo "Amplify finished, but $SITE_URL still serves another build (expected $BUNDLE)." >&2; exit 1
