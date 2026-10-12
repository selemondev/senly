<script lang="ts">
	import type { CustomerPortalSection } from "@senly/billing-core";

	import CustomerPortal, {
		type CustomerPortalProps,
	} from "../../src/components/portal/CustomerPortal.svelte";

	let {
		section = $bindable("overview"),
		checkoutPlanId = $bindable(null),
		...props
	}: Omit<CustomerPortalProps, "section" | "checkoutPlanId"> & {
		section?: CustomerPortalSection;
		checkoutPlanId?: string | null;
	} = $props();
</script>

<output data-testid="bound">{section}|{checkoutPlanId ?? "none"}</output>
<CustomerPortal bind:section bind:checkoutPlanId {...props} />
