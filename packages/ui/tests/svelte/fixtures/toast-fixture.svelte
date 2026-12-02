<script lang="ts">
	import { Toaster } from "../../../src/svelte/toast.js";

	let { limit = 3 }: { limit?: number } = $props();
</script>

<Toaster {limit}><p>App</p></Toaster>
