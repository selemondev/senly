# Paused token or frozen address

## Signal

The token issuer paused the token contract, or froze your receiving address. Transfers to your address fail or stop arriving. Payers report failed sends.

## What Senly already did

Senly kept every open payment attempt. It did not credit any payment that did not arrive on chain. It kept the watch cursor on the last confirmed block.

## Steps

1. Confirm the pause or the freeze on the token's block explorer or the issuer's status page.
2. Stop the token on the affected network. Follow the "Stop a token or a network" runbook.
3. Tell payers with open attempts to pay with another token or network.
4. When the issuer lifts the pause or the freeze, turn the token back on.
5. Check the review queue for transfers that arrived during the pause.
