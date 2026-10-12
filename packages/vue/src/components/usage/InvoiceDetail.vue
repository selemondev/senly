<script setup lang="ts">
import {
	defaultInvoiceDetailLabels,
	INVOICE_DEFAULTS,
	type InvoiceDetailLabels,
	type InvoiceDocument as CoreInvoiceDocument,
	invoiceHasQuantities,
	type InvoiceStatus,
	invoiceStatusLabel,
	isInvoicePayable,
} from "@senly/billing-core";
import { computed, useId, type VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";
import Button from "../../ui/Button.vue";

export type InvoiceDocument = CoreInvoiceDocument<VNodeChild>;

export type InvoiceDetailProps = {
	invoice: InvoiceDocument;
	merchant: { name: string; logo?: VNodeChild };
	/** Bound by `@pay`; the pay button only shows when a listener exists, as in React. */
	onPay?: () => void;
	/** Bound by `@download`; the download button only shows when a listener exists. */
	onDownload?: () => void;
	payLabel?: VNodeChild;
	labels?: Partial<InvoiceDetailLabels>;
	statusLabels?: Partial<Record<InvoiceStatus, string>>;
};

const props = withDefaults(defineProps<InvoiceDetailProps>(), {
	payLabel: INVOICE_DEFAULTS.payLabel,
});

const copy = computed(() => ({
	...defaultInvoiceDetailLabels,
	...props.labels,
}));
const payable = computed(
	() => props.onPay !== undefined && isInvoicePayable(props.invoice.status),
);
const showQuantity = computed(() => invoiceHasQuantities(props.invoice.lines));
const headingId = useId();
</script>

<template>
	<article class="senly-invoice" :aria-labelledby="headingId">
		<div class="senly-invoice__band">
			<header class="senly-invoice__header">
				<div class="senly-invoice__merchant">
					<span v-if="merchant.logo" class="senly-invoice__logo">
						<RenderNode :node="merchant.logo" />
					</span>
					<span class="senly-invoice__merchant-name">{{ merchant.name }}</span>
				</div>
				<div class="senly-invoice__heading">
					<h2 :id="headingId" class="senly-invoice__title">
						{{ copy.title }}{{ " "
						}}<span class="senly-invoice__number">{{ invoice.number }}</span>
					</h2>
					<span class="senly-invoices__status" :data-status="invoice.status">{{
						invoiceStatusLabel(invoice.status, statusLabels)
					}}</span>
				</div>
			</header>
			<div class="senly-invoice__summary">
				<p class="senly-invoice__summary-label">{{ copy.amountDue }}</p>
				<p class="senly-invoice__summary-amount">
					<RenderNode :node="invoice.amountDue" />
				</p>
				<p v-if="invoice.dueOn" class="senly-invoice__summary-due">
					{{ `${copy.due} ${invoice.dueOn}` }}
				</p>
			</div>
		</div>

		<div class="senly-invoice__body">
			<dl class="senly-invoice__meta">
				<div class="senly-invoice__meta-item">
					<dt>{{ copy.issued }}</dt>
					<dd>{{ invoice.issuedOn }}</dd>
				</div>
				<div v-if="invoice.dueOn" class="senly-invoice__meta-item">
					<dt>{{ copy.due }}</dt>
					<dd>{{ invoice.dueOn }}</dd>
				</div>
				<div class="senly-invoice__meta-item">
					<dt>{{ copy.billedTo }}</dt>
					<dd>
						<span class="senly-invoice__party">{{
							invoice.billedTo.name
						}}</span>
						<span v-if="invoice.billedTo.email" class="senly-invoice__email">{{
							invoice.billedTo.email
						}}</span>
					</dd>
				</div>
			</dl>

			<table class="senly-invoice__lines">
				<thead>
					<tr>
						<th scope="col">{{ copy.description }}</th>
						<th v-if="showQuantity" scope="col" class="senly-invoice__numeric">
							{{ copy.quantity }}
						</th>
						<th scope="col" class="senly-invoice__numeric">
							{{ copy.amount }}
						</th>
					</tr>
				</thead>
				<tbody>
					<tr
						v-for="(line, index) in invoice.lines"
						:key="`${line.label}-${index}`"
					>
						<td>{{ line.label }}</td>
						<td v-if="showQuantity" class="senly-invoice__numeric">
							{{ line.quantity }}
						</td>
						<td class="senly-invoice__numeric">
							<RenderNode :node="line.amount" />
						</td>
					</tr>
				</tbody>
			</table>

			<dl class="senly-invoice__totals">
				<div
					v-if="invoice.subtotal !== undefined"
					class="senly-invoice__total-row"
				>
					<dt>{{ copy.subtotal }}</dt>
					<dd><RenderNode :node="invoice.subtotal" /></dd>
				</div>
				<div v-if="invoice.discount" class="senly-invoice__total-row">
					<dt>{{ invoice.discount.label }}</dt>
					<dd><RenderNode :node="invoice.discount.amount" /></dd>
				</div>
				<div class="senly-invoice__total-row">
					<dt>{{ copy.total }}</dt>
					<dd><RenderNode :node="invoice.total" /></dd>
				</div>
				<div class="senly-invoice__total-row senly-invoice__total-row--due">
					<dt>{{ copy.amountDue }}</dt>
					<dd><RenderNode :node="invoice.amountDue" /></dd>
				</div>
			</dl>
		</div>

		<footer v-if="payable || onDownload" class="senly-invoice__footer">
			<Button v-if="onDownload" variant="outline" @click="onDownload()">
				{{ copy.download }}
			</Button>
			<Button v-if="payable" @click="onPay?.()">
				<RenderNode :node="payLabel" />
			</Button>
		</footer>
	</article>
</template>
