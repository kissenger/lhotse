#!/usr/bin/env bash

# Nightly mail check: Gmail login for the site's sending account, and site emails that failed to send
# in the last 24 hours. See tools/check-mail.mjs. On a problem it emails the details through msmtp and
# exits 1, so the scheduled maintenance also reports it.

# If invoked with sh/dash, re-run with bash so pipefail and bash syntax work.
if [ -z "${BASH_VERSION:-}" ]; then
  exec bash "$0" "$@"
fi

set -euo pipefail

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
PROJECT_ROOT="$( dirname "$SCRIPT_DIR" )"
REPO_ROOT="$PROJECT_ROOT"
source "${SCRIPT_DIR}/maintenance-common.sh"

fail() {
  echo "$(date -Iseconds) FAILURE run-mail-check.sh $*" >&2
  exit 1
}

ENV_FILE="${ENV_FILE_OVERRIDE:-${PROJECT_ROOT}/.env}"
if [ ! -f "$ENV_FILE" ]; then
  fail ".env file not found at $ENV_FILE"
fi
maintenance_load_env_file "$ENV_FILE"

cd "$PROJECT_ROOT"

NVM_SCRIPT="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
if [ -s "${NVM_SCRIPT}" ]; then
  # shellcheck disable=SC1091
  . "${NVM_SCRIPT}"
  nvm use >/dev/null || fail "nvm use failed"
fi

echo "$(date -Iseconds) Starting mail check"
if ! node ./tools/check-mail.mjs "$@"; then
  fail "mail check found problems (details emailed to MAIL_TO)"
fi
echo "$(date -Iseconds) Mail check completed OK"
