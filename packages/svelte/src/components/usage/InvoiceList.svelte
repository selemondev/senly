<script lang="ts" module>
	import type {
		InvoiceSummary as CoreInvoiceSummary,
		InvoiceListLabels,
		InvoiceStatus,
	} from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type { InvoiceListLabels, InvoiceStatus };

	export type InvoiceSummary = CoreInvoiceSummary<RenderableNode>;

	export type InvoiceListProps = {
		invoices: InvoiceSummary[];
		onSelect?: (id: string) => void;
		selectedId?: string;
		emptyLabel?: RenderableNode;
		labels?: Partial<InvoiceListLabels>;
		statusLabels?: Partial<Record<InvoiceStatus, string>>;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		defaultInvoiceListLabels,
		INVOICE_DEFAULTS,
		invoiceViewLabel,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { cn } from "../../ui/cn.js";
	import InvoiceStatusBadge from "./InvoiceStatusBadge.svelte";

	let {
		invoices,
		onSelect,
		selectedId,
		emptyLabel = INVOICE_DEFAULTS.emptyLabel,
		labels,
		statusLabels,
		class: className,
	}: InvoiceListProps = $props();

	const copy = $derived({ ...defaultInvoiceListLabels, ...labels });
	const headingId = $props.id();

	function rowClick(id: string, event: MouseEvent) {
		// The number button already handled its own click.
		if (!(event.target instanceof Element) || event.target.closest("button") === null) {
			onSelect?.(id);
		}
	}
</script>

<!-- Markup is written without whitespace between tags so textContent matches the React output. -->
<div class={cn("senly-invoices", className)} data-interactive={onSelect ? "" : undefined}
	><header class="senly-invoices__header"
		><h2 id={headingId} class="senly-invoices__title">{copy.caption}</h2
		><span class="senly-invoices__count">{invoices.length}</span></header
	>{#if invoices.length === 0}<p class="senly-invoices__empty"
			><RenderNode node={emptyLabel} /></p
		>{:else}<div class="senly-invoices__scroll"
			><table class="senly-invoices__table" aria-labelledby={headingId}
				><thead
					><tr
						><th scope="col">{copy.number}</th
						><th scope="col">{copy.status}</th
						><th scope="col" class="senly-invoices__amount">{copy.amount}</th></tr
					></thead
				><tbody
					>{#each invoices as invoice (invoice.id)}{@const selected =
							invoice.id === selectedId}<tr
							class="senly-invoices__row"
							data-selected={selected ? "" : undefined}
							onclick={onSelect ? (event) => rowClick(invoice.id, event) : undefined}
							><td class="senly-invoices__invoice"
								>{#if onSelect}<button
										type="button"
										class="senly-invoices__number senly-invoices__open"
										aria-label={invoiceViewLabel(copy, invoice.number)}
										aria-current={selected ? "true" : undefined}
										onclick={() => onSelect?.(invoice.id)}>{invoice.number}</button
									>{:else}<span class="senly-invoices__number">{invoice.number}</span
									>{/if}<span class="senly-invoices__dates"
									><span>{invoice.date}</span>{#if invoice.dueDate !== undefined}<span
											class="senly-invoices__dates-sep"
											aria-hidden="true">{" · "}</span
										><span>{copy.dueDate} {invoice.dueDate}</span>{/if}</span
								></td
							><td><InvoiceStatusBadge status={invoice.status} labels={statusLabels} /></td
							><td class="senly-invoices__amount"><RenderNode node={invoice.amount} /></td
							></tr
						>{/each}</tbody
				></table
			></div
		>{/if}</div
>
