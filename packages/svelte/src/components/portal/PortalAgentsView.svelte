<script lang="ts">
	import {
		type AnimatedNumberFormat,
		type CustomerPortalAgentOrder as CoreCustomerPortalAgentOrder,
		type CustomerPortalLabels,
		fill,
		portalAgentOrderGroups,
		portalAgentOrderStatus,
	} from "@senly/billing-core";
	import { cn } from "@senly/ui/svelte";
	import { Badge } from "@senly/ui/svelte/badge";
	import { Button } from "@senly/ui/svelte/button";

	import RenderNode, { type RenderableNode } from "../../internal/RenderNode.svelte";
	import AnimatedNumber from "./AnimatedNumber.svelte";
	import PortalIcon from "./PortalIcon.svelte";

	type CustomerPortalAgentOrder = CoreCustomerPortalAgentOrder<RenderableNode>;

	let {
		orders,
		labels,
		format,
		locales,
		onApprove,
		onReject,
	}: {
		orders: CustomerPortalAgentOrder[];
		labels: CustomerPortalLabels;
		format?: AnimatedNumberFormat;
		locales?: string;
		onApprove?: (id: string) => void | Promise<void>;
		onReject?: (id: string, reason: string) => void | Promise<void>;
	} = $props();

	const id = $props.id();
	const groups = $derived(portalAgentOrderGroups(orders));
	let busy = $state<ReadonlySet<string>>(new Set());
	let rejecting = $state<string | null>(null);
	let reason = $state("");
	let reasonInput = $state<HTMLInputElement | null>(null);

	$effect(() => {
		if (rejecting !== null && reasonInput) {
			reasonInput.focus({ preventScroll: true });
		}
	});

	async function run(key: string, task: () => void | Promise<void>) {
		const next = new Set(busy);
		next.add(key);
		busy = next;
		try {
			await task();
		} finally {
			const done = new Set(busy);
			done.delete(key);
			busy = done;
		}
	}

	function startReject(orderId: string) {
		reason = "";
		rejecting = orderId;
	}

	function cancelReject() {
		rejecting = null;
		reason = "";
	}

	function submitReject(event: SubmitEvent, orderId: string) {
		event.preventDefault();
		const trimmed = reason.trim();
		if (!trimmed || !onReject) return;
		void run(`reject:${orderId}`, async () => {
			await onReject(orderId, trimmed);
			rejecting = null;
			reason = "";
		});
	}
</script>

{#snippet money(value: RenderableNode | undefined)}
	{#if typeof value === "number"}
		<AnimatedNumber {value} {format} {locales} />
	{:else if value !== undefined}
		<RenderNode node={value} />
	{/if}
{/snippet}

{#if groups.waiting.length > 0}
	<section class="senly-customer-portal__section" aria-labelledby={`${id}-waiting`}>
		<div class="senly-customer-portal__section-head">
			<h4 id={`${id}-waiting`} class="senly-customer-portal__label">
				{labels.agentOrdersWaiting}
			</h4>
		</div>
		<ul class="senly-customer-portal__approvals">
			{#each groups.waiting as order (order.id)}
				{const detailParts = $derived([
					order.description,
					order.limit ? fill(labels.agentOverLimit, { limit: order.limit }) : null,
					order.approveBy ? fill(labels.agentApproveBy, { date: order.approveBy }) : null,
				].filter((part): part is string => Boolean(part)))}
				<li class="senly-customer-portal__approval">
					<div class="senly-customer-portal__approval-main">
						<span class="senly-customer-portal__method-label">{order.agentName}</span>
						<span class="senly-customer-portal__approval-amount">
							{@render money(order.amount)}
						</span>
						<span class="senly-customer-portal__approval-detail">
							{detailParts.join(" · ")}
						</span>
					</div>
					{#if rejecting === order.id && onReject}
						<form
							class="senly-customer-portal__inline-form"
							onsubmit={(event) => submitReject(event, order.id)}
						>
							<label class="senly-customer-portal__field">
								<span class="senly-customer-portal__label">{labels.rejectReason}</span>
								<input
									bind:this={reasonInput}
									bind:value={reason}
									class="senly-customer-portal__add-method-input"
									maxlength={1000}
									required
								/>
							</label>
							<div class="senly-customer-portal__form-actions">
								<Button type="button" size="sm" variant="secondary" onclick={cancelReject}>
									{labels.cancelLabel}
								</Button>
								<Button
									type="submit"
									size="sm"
									variant="destructive"
									pending={busy.has(`reject:${order.id}`)}
									disabled={!reason.trim()}
								>
									{labels.rejectOrder}
								</Button>
							</div>
						</form>
					{:else if onApprove || onReject}
						<div class="senly-customer-portal__form-actions">
							{#if onReject}
								<Button size="sm" variant="destructive-outline" onclick={() => startReject(order.id)}>
									{labels.reject}
								</Button>
							{/if}
							{#if onApprove}
								<Button
									size="sm"
									pending={busy.has(`approve:${order.id}`)}
									onclick={() => void run(`approve:${order.id}`, () => onApprove(order.id))}
								>
									{labels.approve}
								</Button>
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{/if}

<section class="senly-customer-portal__section" aria-labelledby={`${id}-orders`}>
	<div class="senly-customer-portal__section-head">
		<h4 id={`${id}-orders`} class="senly-customer-portal__label">{labels.agentOrders}</h4>
	</div>
	{#if groups.rest.length > 0}
		<ul class="senly-customer-portal__methods">
			{#each groups.rest as order (order.id)}
				{const status = $derived(portalAgentOrderStatus[order.status])}
				<li class="senly-customer-portal__method">
					<span class="senly-customer-portal__method-icon">
						<PortalIcon name="agent" />
					</span>
					<span class="senly-customer-portal__method-text">
						<span class="senly-customer-portal__method-label">{order.agentName}</span>
						<span class="senly-customer-portal__muted">
							{`${order.description} · ${order.date}`}
						</span>
					</span>
					<div class="senly-customer-portal__method-actions">
						<Badge
							variant="outline"
							class={cn(
								"senly-customer-portal__status",
								`senly-customer-portal__status--${status.tone}`,
							)}
						>
							{status.label}
						</Badge>
						<span class="senly-customer-portal__row-amount">
							{@render money(order.amount)}
						</span>
					</div>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="senly-customer-portal__empty">{labels.noAgentOrders}</p>
	{/if}
	<p class="senly-customer-portal__note">{labels.agentsNote}</p>
</section>
