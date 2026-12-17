<script setup lang="ts">
import {
	CUSTOMER_PORTAL_DEFAULTS,
	type CustomerPortalLabels,
	isInvoicePayable,
	portalInvoiceStatus,
	portalPayInvoiceLabel,
	portalViewInvoiceLabel,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";

import RenderNode from "../../internal/RenderNode";
import { ChevronRightIcon } from "./customer-portal-icons";
import type { CustomerPortalInvoice } from "./customer-portal-types";
import PortalStatusPill from "./PortalStatusPill.vue";
import ScrollFadeList from "./ScrollFadeList.vue";

const props = withDefaults(
	defineProps<{
		invoices: CustomerPortalInvoice[];
		labels: CustomerPortalLabels;
		full?: boolean;
		onViewInvoice?: (id: string) => void;
		onPayInvoice?: (id: string) => void;
		busyId?: string;
	}>(),
	{
		full: false,
		onViewInvoice: undefined,
		onPayInvoice: undefined,
		busyId: undefined,
	},
);

const openFromRow = (event: MouseEvent, id: string) => {
	if (
		!(event.target instanceof Element) ||
		event.target.closest("button") === null
	) {
		props.onViewInvoice?.(id);
	}
};
</script>

<template>
	<p v-if="invoices.length === 0" class="senly-customer-portal__empty">
		{{ labels.noInvoices }}
	</p>
	<div v-else class="senly-customer-portal__card">
		<ScrollFadeList
			class="senly-customer-portal__invoice-scroll"
			:max-height="full ? '24rem' : undefined"
		>
			<table
				class="senly-customer-portal__invoices"
				:data-full="full ? '' : undefined"
				:data-interactive="onViewInvoice ? '' : undefined"
			>
				<colgroup>
					<col />
					<col class="senly-customer-portal__col-status" />
					<col class="senly-customer-portal__col-amount" />
					<col class="senly-customer-portal__col-action" />
				</colgroup>
				<thead
					:class="
						full
							? 'senly-customer-portal__invoice-head'
							: 'senly-customer-portal__sr-only'
					"
				>
					<tr>
						<th scope="col">{{ labels.invoiceNumber }}</th>
						<th scope="col">{{ labels.invoiceStatusLabel }}</th>
						<th scope="col" class="senly-customer-portal__invoice-amount">
							{{ labels.invoiceAmount }}
						</th>
						<th scope="col">
							<span class="senly-customer-portal__sr-only">{{
								CUSTOMER_PORTAL_DEFAULTS.actionsLabel
							}}</span>
						</th>
					</tr>
				</thead>
				<tbody>
					<tr
						v-for="invoice in invoices"
						:key="invoice.id"
						class="senly-customer-portal__invoice"
						@click="onViewInvoice ? openFromRow($event, invoice.id) : undefined"
					>
						<td
							class="senly-customer-portal__invoice-cell senly-customer-portal__invoice-main"
						>
							<button
								v-if="onViewInvoice"
								type="button"
								class="senly-customer-portal__invoice-number senly-customer-portal__invoice-open"
								:aria-label="portalViewInvoiceLabel(labels, invoice.number)"
								@click="onViewInvoice(invoice.id)"
							>
								{{ invoice.number }}
							</button>
							<span v-else class="senly-customer-portal__invoice-number">{{
								invoice.number
							}}</span>
							<span class="senly-customer-portal__invoice-dates">
								<span>{{ invoice.date }}</span>
								<template v-if="invoice.dueDate">
									<span aria-hidden="true">{{ " · " }}</span>
									<span>{{ labels.invoiceDue }} {{ invoice.dueDate }}</span>
								</template>
							</span>
						</td>
						<td class="senly-customer-portal__invoice-cell">
							<PortalStatusPill
								:tone="portalInvoiceStatus[invoice.status].tone"
							>
								{{ portalInvoiceStatus[invoice.status].label }}
							</PortalStatusPill>
						</td>
						<td
							class="senly-customer-portal__invoice-cell senly-customer-portal__invoice-amount"
						>
							<RenderNode :node="invoice.amount" />
						</td>
						<td
							class="senly-customer-portal__invoice-cell senly-customer-portal__invoice-action"
						>
							<Button
								v-if="isInvoicePayable(invoice.status) && onPayInvoice"
								size="sm"
								:aria-label="portalPayInvoiceLabel(labels, invoice.number)"
								:disabled="busyId === invoice.id"
								:aria-busy="busyId === invoice.id || undefined"
								@click="onPayInvoice(invoice.id)"
							>
								{{ labels.payNow }}
							</Button>
							<ChevronRightIcon v-else-if="onViewInvoice" />
						</td>
					</tr>
				</tbody>
			</table>
		</ScrollFadeList>
	</div>
</template>
