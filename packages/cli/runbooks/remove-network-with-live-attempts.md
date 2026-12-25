# Remove a network with live attempts

## Signal

You want to remove a network, and it still has open payment attempts. **`senly doctor`** or the provider report names the network.

## What Senly already did

Senly keeps watching a network while it has open attempts. It does not cancel an attempt for you.

## Steps

1. Stop new payments on the network. Follow the "Stop a token or a network" runbook.
2. List the open attempts for the network in Studio.
3. Wait until each open attempt settles or expires. Do not shorten the watch window.
4. Resolve every held receipt for the network in the review queue.
5. Remove the network's variables from the environment.
6. Restart Senly and run **`senly doctor`**.
