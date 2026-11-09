#!/bin/bash
ACCOUNT_PREFIX="${1:-seleb}"
THRESHOLD="${2:-90}"
INTERVAL="${3:-240}"
LOG="$HOME/.cache/senly-launch-hunt/usage.log"
while true; do
	omp usage invalidate -p anthropic >/dev/null 2>&1
	JSON=$(omp usage -p anthropic --json 2>/dev/null)
	USED=$(printf '%s' "$JSON" | jq -r --arg p "$ACCOUNT_PREFIX" '[.reports[] | select((.metadata.email // "") | startswith($p)) | .limits[] | select(.id == "anthropic:7d") | .amount.used] | first // empty' 2>/dev/null)
	ALL=$(printf '%s' "$JSON" | jq -r '[.reports[] | ((.metadata.email // "?")[0:5] + "=" + ([.limits[] | select(.id == "anthropic:7d") | .amount.used | tostring] | join(",")))] | join(" ")' 2>/dev/null)
	if [ -n "$USED" ]; then
		echo "$(date '+%Y-%m-%d %H:%M:%S') $ACCOUNT_PREFIX=$USED all=[$ALL]" >>"$LOG"
		if [ "$(printf '%.0f' "$USED")" -ge "$THRESHOLD" ]; then
			echo "USAGE_LIMIT_REACHED account=$ACCOUNT_PREFIX weekly_used=$USED threshold=$THRESHOLD all=[$ALL]"
			exit 0
		fi
	else
		echo "$(date '+%Y-%m-%d %H:%M:%S') usage read failed" >>"$LOG"
	fi
	sleep "$INTERVAL"
done
