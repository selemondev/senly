<script lang="ts">
	import { MPESA_LOGO } from "@senly/billing-core";
	import type { SVGAttributes } from "svelte/elements";

	import NetworkLogo from "./NetworkLogo.svelte";

	let props: SVGAttributes<SVGSVGElement> = $props();
</script>

<NetworkLogo logo={MPESA_LOGO} {...props} />
