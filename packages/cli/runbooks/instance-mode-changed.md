# Instance mode changed

## Signal

The readiness check at `/ready` returns `not_ready` with the reason `mode_guard`. The provider report shows `instance_mode_changed`. **`senly doctor`** fails the `instanceMode` check.

## What Senly already did

Senly found that the environment selects a different mode from the mode stored in the database. It stopped serving payments. It did not write to the database.

## Steps

1. Run **`senly doctor`** and read the stored mode and the environment mode.
2. If the environment is wrong, fix the provider variables so they select the stored mode.
3. If the database is wrong, point `DATABASE_URL` at a database for the mode the environment selects.
4. Never use a live database in test mode, or a test database in live mode.
5. Restart Senly and confirm `/ready` returns `ready`.
