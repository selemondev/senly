<script lang="ts">
	import {
		type CustomerPortalLabels,
		portalPlanFeatures,
		type PricingPlan,
	} from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";
	import PortalIcon from "./PortalIcon.svelte";

	let {
		plans,
		currentId,
		labels,
	}: {
		plans: readonly PricingPlan<RenderableNode>[];
		currentId?: string;
		labels: CustomerPortalLabels;
	} = $props();

	let open = $state(true);
	const bodyId = $props.id();
	const features = $derived(portalPlanFeatures(plans));
</script>

{#if features.length > 0}
	<div class="senly-customer-portal__compare" data-open={open ? "" : undefined}>
		<button
			type="button"
			class="senly-customer-portal__compare-toggle"
			aria-expanded={open}
			aria-controls={bodyId}
			onclick={() => (open = !open)}
		>
			{labels.comparePlans}
			<PortalIcon name="chevron" />
		</button>
		<div id={bodyId} class="senly-customer-portal__compare-body" inert={!open}>
			<div class="senly-customer-portal__compare-inner">
				<table class="senly-customer-portal__matrix">
					<thead>
						<tr>
							<th scope="col">
								<span class="senly-customer-portal__sr-only">{labels.feature}</span>
							</th>
							{#each plans as plan (plan.id)}
								<th scope="col" data-current={plan.id === currentId ? "" : undefined}>
									<span class="senly-customer-portal__matrix-plan">{plan.name}</span>
									{#if plan.id === currentId}
										<span class="senly-customer-portal__matrix-current">
											{labels.currentPlanBadge}
										</span>
									{/if}
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each features as feature (feature)}
							<tr>
								<th scope="row">{feature}</th>
								{#each plans as plan (plan.id)}
									{const has = $derived(plan.features.includes(feature))}
									<td
										data-included={has ? "" : undefined}
										data-current={plan.id === currentId ? "" : undefined}
									>
										<PortalIcon name={has ? "check" : "minus"} />
										<span class="senly-customer-portal__sr-only">
											{has ? labels.included : labels.notIncluded}
										</span>
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	</div>
{/if}
