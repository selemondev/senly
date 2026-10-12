<script lang="ts" module>
	import type {
		InvoiceDetailLabels,
		InvoiceDocument as CoreInvoiceDocument,
		InvoiceLine as CoreInvoiceLine,
		InvoiceStatus,
	} from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type { InvoiceDetailLabels };

	export type InvoiceLine = CoreInvoiceLine<RenderableNode>;
	export type InvoiceDocument = CoreInvoiceDocument<RenderableNode>;

	export type InvoiceDetailProps = {
		invoice: InvoiceDocument;
		merchant: { name: string; logo?: RenderableNode };
		onPay?: () => void;
		onDownload?: () => void;
		payLabel?: RenderableNode;
		labels?: Partial<InvoiceDetailLabels>;
		statusLabels?: Partial<Record<InvoiceStatus, string>>;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		defaultInvoiceDetailLabels,
		INVOICE_DEFAULTS,
		invoiceHasQuantities,
		isInvoicePayable,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import Button from "../../ui/button.svelte";
	import { cn } from "../../ui/cn.js";
	import InvoiceStatusBadge from "./InvoiceStatusBadge.svelte";

	let {
		invoice,
		merchant,
		onPay,
		onDownload,
		payLabel = INVOICE_DEFAULTS.payLabel,
		labels,
		statusLabels,
		class: className,
	}: InvoiceDetailProps = $props();

	const copy = $derived({ ...defaultInvoiceDetailLabels, ...labels });
	const payable = $derived(onPay !== undefined && isInvoicePayable(invoice.status));
	const showQuantity = $derived(invoiceHasQuantities(invoice.lines));
	const headingId = $props.id();
</script>

<!-- Markup is written without whitespace between tags so textContent matches the React output. -->
<article class={cn("senly-invoice", className)} aria-labelledby={headingId}
	><div class="senly-invoice__band"
		><header class="senly-invoice__header"
			><div class="senly-invoice__merchant"
				>{#if merchant.logo}<span class="senly-invoice__logo"
						><RenderNode node={merchant.logo} /></span
					>{/if}<span class="senly-invoice__merchant-name">{merchant.name}</span></div
			><div class="senly-invoice__heading"
				><h2 id={headingId} class="senly-invoice__title"
					>{copy.title}{" "}<span class="senly-invoice__number">{invoice.number}</span></h2
				><InvoiceStatusBadge status={invoice.status} labels={statusLabels} /></div
			></header
		><div class="senly-invoice__summary"
			><p class="senly-invoice__summary-label">{copy.amountDue}</p
			><p class="senly-invoice__summary-amount"><RenderNode node={invoice.amountDue} /></p
			>{#if invoice.dueOn}<p class="senly-invoice__summary-due">{copy.due} {invoice.dueOn}</p
				>{/if}</div
		></div
	><div class="senly-invoice__body"
		><dl class="senly-invoice__meta"
			><div class="senly-invoice__meta-item"
				><dt>{copy.issued}</dt
				><dd>{invoice.issuedOn}</dd></div
			>{#if invoice.dueOn}<div class="senly-invoice__meta-item"
					><dt>{copy.due}</dt
					><dd>{invoice.dueOn}</dd></div
				>{/if}<div class="senly-invoice__meta-item"
				><dt>{copy.billedTo}</dt
				><dd
					><span class="senly-invoice__party">{invoice.billedTo.name}</span
					>{#if invoice.billedTo.email}<span class="senly-invoice__email"
							>{invoice.billedTo.email}</span
						>{/if}</dd
				></div
			></dl
		><table class="senly-invoice__lines"
			><thead
				><tr
					><th scope="col">{copy.description}</th
					>{#if showQuantity}<th scope="col" class="senly-invoice__numeric"
							>{copy.quantity}</th
						>{/if}<th scope="col" class="senly-invoice__numeric">{copy.amount}</th></tr
				></thead
			><tbody
				>{#each invoice.lines as line, index (`${line.label}-${index}`)}<tr
						><td>{line.label}</td
						>{#if showQuantity}<td class="senly-invoice__numeric"
								><RenderNode node={line.quantity} /></td
							>{/if}<td class="senly-invoice__numeric"><RenderNode node={line.amount} /></td
						></tr
					>{/each}</tbody
			></table
		><dl class="senly-invoice__totals"
			>{#if invoice.subtotal !== undefined}<div class="senly-invoice__total-row"
					><dt>{copy.subtotal}</dt
					><dd><RenderNode node={invoice.subtotal} /></dd></div
				>{/if}{#if invoice.discount}<div class="senly-invoice__total-row"
					><dt>{invoice.discount.label}</dt
					><dd><RenderNode node={invoice.discount.amount} /></dd></div
				>{/if}<div class="senly-invoice__total-row"
				><dt>{copy.total}</dt
				><dd><RenderNode node={invoice.total} /></dd></div
			><div class="senly-invoice__total-row senly-invoice__total-row--due"
				><dt>{copy.amountDue}</dt
				><dd><RenderNode node={invoice.amountDue} /></dd></div
			></dl
		></div
	>{#if payable || onDownload}<footer class="senly-invoice__footer"
			>{#if onDownload}<Button variant="outline" onclick={onDownload}>{copy.download}</Button
				>{/if}{#if payable}<Button onclick={onPay}><RenderNode node={payLabel} /></Button
				>{/if}</footer
		>{/if}</article
>
