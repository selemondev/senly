# Restore or clone

## Signal

You restored a database from a backup, or cloned a database to a new deployment.

## What Senly already did

Before the first confirm on a restored or cloned database, Senly starts in intake mode. In intake mode `/ready` returns `intake` and Senly confirms no payment. Senly deletes every `*-send` job, so no stale webhook or email goes out. Senly quarantines every match offset for the longest watch window, so no old transfer matches a new attempt.

## Steps

1. Start Senly on the restored or cloned database and confirm `/ready` returns `intake`.
2. Run **`senly doctor`** and fix every failing check.
3. Check that the receiving accounts in the environment match the pinned accounts.
4. Wait until the quarantine ends. The quarantine lasts the longest watch window of any active network.
5. Restart Senly without intake mode and confirm `/ready` returns `ready`.
6. A rehearsal copy runs only with test credentials. Never start a rehearsal copy with live credentials or live receiving accounts.
