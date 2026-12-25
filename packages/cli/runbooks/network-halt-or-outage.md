# Network halt or outage

## Signal

Network health shows the network as unhealthy. The chain head stops moving, or the RPC provider stops answering.

## What Senly already did

Senly marked the network unhealthy in `provider_network_health`. It stopped offering the network at checkout. It kept the watch cursor on the last confirmed block.

## Steps

1. Check the chain's status page to see if the chain halted or only your RPC provider failed.
2. If only the RPC provider failed, follow the "Change an RPC provider" runbook.
3. If the chain halted, wait. Do not change the watch cursor.
4. When blocks move again, confirm the network health returns to healthy.
5. Check the review queue for transfers that arrived during the outage.
6. Run **`senly doctor`** and confirm the `receipts` check passes.
