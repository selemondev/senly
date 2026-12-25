# Review queue

## Signal

Studio shows receipts in the review queue. **`senly doctor`** may report `inflow_difference` under `receipts`.

## What Senly already did

Senly matched each transfer it could to a payment attempt. It held every receipt it could not match, and it credited no customer for a held receipt. Each held receipt keeps its review reason.

## Steps

1. Open Studio and go to the review queue.
2. Open the oldest held receipt and read its review reason.
3. Find the payment attempt the payer meant to pay. Use the amount, the time and the payer reference.
4. Resolve the receipt against that attempt, or ignore it if no attempt fits. Enter your actor name.
5. If you credited the wrong customer, use `reassign_credit` on the receipt. Do not post a manual ledger entry.
6. Run **`senly doctor`** and confirm the `receipts` check passes.
