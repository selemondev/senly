<script lang="ts">
	import {
		type CustomerPortalLabels,
		type CustomerPortalSeats,
		portalSeatInitials,
		portalSeatsLine,
	} from "@senly/billing-core";

	import HoldToConfirm from "./HoldToConfirm.svelte";

	let {
		seats,
		labels,
		onRemove,
	}: {
		seats: CustomerPortalSeats;
		labels: CustomerPortalLabels;
		onRemove?: (id: string) => void | Promise<void>;
	} = $props();

	const id = $props.id();
</script>

<section class="senly-customer-portal__section" aria-labelledby={`${id}-seats`}>
	<div class="senly-customer-portal__section-head">
		<h4 id={`${id}-seats`} class="senly-customer-portal__label">{labels.seats}</h4>
		<span class="senly-customer-portal__muted">{portalSeatsLine(seats, labels)}</span>
	</div>
	<ul class="senly-customer-portal__methods">
		{#each seats.holders as holder (holder.id)}
			<li class="senly-customer-portal__method">
				<span class="senly-customer-portal__method-icon">
					<span class="senly-customer-portal__initials" aria-hidden="true">
						{portalSeatInitials(holder.name)}
					</span>
				</span>
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{holder.name}</span>
					{#if holder.detail}
						<span class="senly-customer-portal__muted">{holder.detail}</span>
					{/if}
				</span>
				{#if onRemove && holder.removable !== false}
					<div class="senly-customer-portal__method-actions">
						<HoldToConfirm
							class="senly-customer-portal__danger"
							tone="destructive"
							label={labels.removeSeat}
							holdLabel={labels.holdToRemove}
							hint={labels.holdHint}
							undoLabel={labels.undo}
							pendingAnnouncement={labels.removeSeatPending}
							onConfirm={() => void onRemove(holder.id)}
						/>
					</div>
				{/if}
			</li>
		{/each}
	</ul>
</section>
