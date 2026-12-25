# Change an RPC provider

## Signal

Network health shows the network as unhealthy, or watch cursors stop moving. **`senly doctor`** names the network under `providerReport`.

## What Senly already did

Senly kept the last confirmed block in `provider_watch_cursors`. It did not skip any block. It retried the RPC requests that failed.

## Steps

1. Pick a new RPC provider that serves the same chain ID.
2. Add the new URL to the network's RPC URL variable. Keep the old URL in the list until the switch is done.
3. Restart Senly.
4. Run **`senly doctor`** and confirm the network passes under `providerReport`.
5. Watch the cursor in Studio until it moves past the current chain head.
6. Remove the old URL from the variable and restart Senly.
