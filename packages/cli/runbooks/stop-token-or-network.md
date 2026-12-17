# Stop a token or a network

## Signal

You need to stop taking payments in one token, or on one network.

## What Senly already did

Senly offers only the tokens and networks set in the environment. It keeps watching open attempts for a token or a network you remove.

## Steps

1. To stop a token, remove it from the network's assets variable.
2. To stop a network, remove its address variable.
3. Restart Senly.
4. Confirm checkout no longer offers the token or the network.
5. Let open attempts settle or expire. Check the review queue for late transfers.
