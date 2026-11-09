#!/bin/bash
# usage: land.sh <ID>:<sha> [<ID>:<sha> ...]   (cherry-pick, push, PR, merge; tests run at the end)
export PATH="$HOME/.local/bin:$HOME/.local/container-tools/bin:$PATH"
export TURBO_CACHE_DIR=/Users/brahanus/Desktop/senly/.turbo/cache
HUNT="$HOME/.cache/senly-launch-hunt"
WT=/Users/brahanus/Desktop/senly-wt/integration
RUNS="$HUNT/runs"
LEDGER="$HUNT/ledger.tsv"
cd "$WT" || exit 2

for ITEM in "$@"; do
	ID="${ITEM%%:*}"
	SHA="${ITEM##*:}"
	if [ -f "$HUNT/STOP" ]; then
		echo "STOPPED before $ID: stop file present"
		exit 9
	fi
	SUBJECT=$(git log -1 --format=%s "$SHA")
	BODY=$(git log -1 --format=%b "$SHA")
	SLUG=$(printf '%s' "$SUBJECT" | sed -E 's/^[a-z]+(\([a-z-]+\))?: //' | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+|-+$//g' | cut -c1-60 | sed -E 's/-+$//')
	TYPE=$(printf '%s' "$SUBJECT" | sed -E 's/^([a-z]+).*/\1/')
	BRANCH="$TYPE/$SLUG"
	git fetch -q origin dev || { echo "FAIL $ID: fetch"; exit 3; }
	git checkout -q -B "$BRANCH" origin/dev || { echo "FAIL $ID: checkout"; exit 3; }
	if ! git cherry-pick "$SHA" >/dev/null 2>&1; then
		echo "FAIL $ID: cherry-pick conflict in: $(git diff --name-only --diff-filter=U | tr '\n' ' ')"
		git cherry-pick --abort
		exit 4
	fi
	if git show --name-only --format= HEAD | grep -qE '^(\.agents/|\.claude/|AGENTS\.md|CLAUDE\.md|docs/superpowers/|docs/standards/|BILLING-REMAINING-WORK\.md|\.superpowers/)'; then
		echo "FAIL $ID: commit carries agent files"
		exit 5
	fi
	if git log -1 --format=%B HEAD | grep -qiE '\b[CHML]-[0-9]{2}\b|superpowers|docs/standards|bug hunt|reviewer|sub-?agent'; then
		echo "FAIL $ID: commit message names a bug ID, plan or agent"
		exit 5
	fi
	if git show --name-only --format= HEAD | grep -qE '^packages/(errors|logger|shared|machines|std-env|webhooks|billing-core)/'; then
		bunx turbo build --filter='./packages/*' --ui=stream >"$RUNS/$ID.build.log" 2>&1 || { echo "FAIL $ID: build"; tail -5 "$RUNS/$ID.build.log"; exit 5; }
	fi
	git push -q -u origin "$BRANCH" >"$RUNS/$ID.push.log" 2>&1 || { echo "FAIL $ID: push (lint/typecheck hook?)"; tail -15 "$RUNS/$ID.push.log"; exit 7; }
	PR_URL=$(gh pr create --base dev --head "$BRANCH" --title "$SUBJECT" --body "$BODY" 2>"$RUNS/$ID.pr.log") || { echo "FAIL $ID: pr create"; tail -3 "$RUNS/$ID.pr.log"; exit 7; }
	gh pr merge "$PR_URL" --merge >>"$RUNS/$ID.pr.log" 2>&1 || { echo "FAIL $ID: pr merge $PR_URL"; tail -3 "$RUNS/$ID.pr.log"; exit 7; }
	git fetch -q origin dev
	printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$ID" "$(git rev-parse --short HEAD)" "$(git rev-parse --short origin/dev)" "$PR_URL" "$(date '+%Y-%m-%d %H:%M')" "$SUBJECT" >>"$LEDGER"
	echo "LANDED $ID $(git rev-parse --short HEAD) $PR_URL"
done
