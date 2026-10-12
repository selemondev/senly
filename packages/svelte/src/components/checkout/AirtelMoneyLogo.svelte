<script lang="ts">
	import { AIRTEL_MONEY_LOGO } from "@senly/billing-core";
	import type { SVGAttributes } from "svelte/elements";

	import NetworkLogo from "./NetworkLogo.svelte";

	let props: SVGAttributes<SVGSVGElement> = $props();
</script>

<NetworkLogo logo={AIRTEL_MONEY_LOGO} {...props} />
