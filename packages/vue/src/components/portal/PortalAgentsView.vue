<script setup lang="ts">
import {
	type AnimatedNumberFormat,
	type CustomerPortalLabels,
	fill,
	portalAgentOrderGroups,
	portalAgentOrderStatus,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { computed, ref, useId } from "vue";

import RenderNode from "../../internal/RenderNode";
import AnimatedNumber from "./AnimatedNumber.vue";
import { AgentIcon } from "./customer-portal-icons";
import type { CustomerPortalAgentOrder } from "./customer-portal-types";
import PortalStatusPill from "./PortalStatusPill.vue";

const props = defineProps<{
	orders: CustomerPortalAgentOrder[];
	labels: CustomerPortalLabels;
	format?: AnimatedNumberFormat;
	locales?: string;
	onApprove?: (id: string) => void | Promise<void>;
	onReject?: (id: string, reason: string) => void | Promise<void>;
}>();

const id = useId();
const groups = computed(() => portalAgentOrderGroups(props.orders));
const rejecting = ref<string | null>(null);
const reason = ref("");
const busy = ref<Set<string>>(new Set());

async function run(key: string, task: () => void | Promise<void>) {
	busy.value = new Set(busy.value).add(key);
	try {
		await task();
	} finally {
		const next = new Set(busy.value);
		next.delete(key);
		busy.value = next;
	}
}

function startReject(orderId: string) {
	rejecting.value = orderId;
	reason.value = "";
}

function submitReject(orderId: string) {
	const trimmed = reason.value.trim();
	if (!trimmed || !props.onReject) return;
	const handler = props.onReject;
	void run(`reject:${orderId}`, async () => {
		await handler(orderId, trimmed);
		rejecting.value = null;
		reason.value = "";
	});
}

function orderDetail(order: CustomerPortalAgentOrder): string {
	return [
		order.description,
		order.limit
			? fill(props.labels.agentOverLimit, { limit: order.limit })
			: null,
		order.approveBy
			? fill(props.labels.agentApproveBy, { date: order.approveBy })
			: null,
	]
		.filter(Boolean)
		.join(" · ");
}
</script>

<template>
	<section
		v-if="groups.waiting.length > 0"
		class="senly-customer-portal__section"
		:aria-labelledby="`${id}-waiting`"
	>
		<div class="senly-customer-portal__section-head">
			<h4 :id="`${id}-waiting`" class="senly-customer-portal__label">
				{{ labels.agentOrdersWaiting }}
			</h4>
		</div>
		<ul class="senly-customer-portal__approvals">
			<li
				v-for="order in groups.waiting"
				:key="order.id"
				class="senly-customer-portal__approval"
			>
				<div class="senly-customer-portal__approval-main">
					<span class="senly-customer-portal__method-label">{{
						order.agentName
					}}</span>
					<span class="senly-customer-portal__approval-amount">
						<AnimatedNumber
							v-if="typeof order.amount === 'number' && format"
							:value="order.amount"
							:format="format"
							:locales="locales"
						/>
						<RenderNode v-else :node="order.amount" />
					</span>
					<span class="senly-customer-portal__approval-detail">{{
						orderDetail(order)
					}}</span>
				</div>
				<form
					v-if="rejecting === order.id && onReject"
					class="senly-customer-portal__inline-form"
					@submit.prevent="submitReject(order.id)"
				>
					<label class="senly-customer-portal__field">
						<span class="senly-customer-portal__label">{{
							labels.rejectReason
						}}</span>
						<input
							v-model="reason"
							class="senly-customer-portal__add-method-input"
							maxlength="1000"
							required
						/>
					</label>
					<div class="senly-customer-portal__form-actions">
						<Button
							type="button"
							size="sm"
							variant="secondary"
							@click="rejecting = null"
						>
							{{ labels.cancelLabel }}
						</Button>
						<Button
							type="submit"
							size="sm"
							variant="destructive"
							:pending="busy.has(`reject:${order.id}`)"
							:disabled="!reason.trim()"
						>
							{{ labels.rejectOrder }}
						</Button>
					</div>
				</form>
				<div
					v-else-if="onApprove || onReject"
					class="senly-customer-portal__form-actions"
				>
					<Button
						v-if="onReject"
						size="sm"
						variant="destructive-outline"
						@click="startReject(order.id)"
					>
						{{ labels.reject }}
					</Button>
					<Button
						v-if="onApprove"
						size="sm"
						:pending="busy.has(`approve:${order.id}`)"
						@click="void run(`approve:${order.id}`, () => onApprove!(order.id))"
					>
						{{ labels.approve }}
					</Button>
				</div>
			</li>
		</ul>
	</section>

	<section
		class="senly-customer-portal__section"
		:aria-labelledby="`${id}-orders`"
	>
		<div class="senly-customer-portal__section-head">
			<h4 :id="`${id}-orders`" class="senly-customer-portal__label">
				{{ labels.agentOrders }}
			</h4>
		</div>
		<ul v-if="groups.rest.length > 0" class="senly-customer-portal__methods">
			<li
				v-for="order in groups.rest"
				:key="order.id"
				class="senly-customer-portal__method"
			>
				<span class="senly-customer-portal__method-icon"><AgentIcon /></span>
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{{
						order.agentName
					}}</span>
					<span class="senly-customer-portal__muted"
						>{{ order.description }} · {{ order.date }}</span
					>
				</span>
				<div class="senly-customer-portal__method-actions">
					<PortalStatusPill :tone="portalAgentOrderStatus[order.status].tone">
						{{ portalAgentOrderStatus[order.status].label }}
					</PortalStatusPill>
					<span class="senly-customer-portal__row-amount">
						<AnimatedNumber
							v-if="typeof order.amount === 'number' && format"
							:value="order.amount"
							:format="format"
							:locales="locales"
						/>
						<RenderNode v-else :node="order.amount" />
					</span>
				</div>
			</li>
		</ul>
		<p v-else class="senly-customer-portal__empty">
			{{ labels.noAgentOrders }}
		</p>
		<p class="senly-customer-portal__note">{{ labels.agentsNote }}</p>
	</section>
</template>
