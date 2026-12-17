<script lang="ts">
	import { type InvoiceStatus, invoiceStatusLabel } from "@senly/billing-core";

	let {
		status,
		labels,
	}: {
		status: InvoiceStatus;
		labels?: Partial<Record<InvoiceStatus, string>>;
	} = $props();
</script>

<span class="senly-invoices__status" data-status={status}>{invoiceStatusLabel(status, labels)}</span>
