#!/usr/bin/env bash
set -euo pipefail

case "$GITHUB_EVENT_NAME" in
  pull_request)
    base=$(jq -er '.pull_request.base.sha' "$GITHUB_EVENT_PATH")
    ;;
  push)
    base=$(jq -er '.before' "$GITHUB_EVENT_PATH")
    if ! git cat-file -e "$base^{commit}" 2>/dev/null && jq -e '.forced or .created' "$GITHUB_EVENT_PATH" >/dev/null; then
      echo "The previous branch tip is unavailable. Comparing with the first parent of HEAD." >&2
      base=$(git rev-parse --verify HEAD^)
    fi
    ;;
  workflow_dispatch)
    base=$(git rev-parse --verify HEAD^)
    ;;
  *)
    exit 1
    ;;
esac

[[ "$base" =~ ^[0-9a-f]{40}$ ]]
git cat-file -e "$base^{commit}"
echo "BASE_SHA=$base"
