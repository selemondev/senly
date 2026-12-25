# Rotate a receiving address

## Signal

The readiness check at `/ready` returns `not_ready` with the reason `account_guard`. The provider report shows `receiving_account_changed` for the network.

## What Senly already did

Senly compared the receiving account in the environment with the account pinned in `provider_network_accounts`. They differ, so Senly stopped serving payments on that network. It kept watching the pinned account.

## Steps

1. Confirm the new address is yours and can receive every asset you accept on the network.
2. Wait until no open payment attempt points at the old address. Check the attempts list in Studio.
3. Set the new address in the network's address variable.
4. Run **`senly providers accept-account <slug> --actor <id>`**. It prints the pinned address and the new address. Type the last 6 characters of the new address to accept it. In scripts, pass `--yes --account <address>` instead.
5. Restart the Senly instance and confirm `/ready` returns `ready`.
6. Send one small live payment to the new address and confirm it settles. Run **`senly doctor`** and check `goLive`.
