<script setup lang="ts">
import type { CustomerPortalTone } from "@senly/billing-core";
import { Badge } from "@senly/ui/vue/badge";

defineProps<{ tone: CustomerPortalTone }>();
</script>

<template>
	<Badge
		variant="outline"
		:class="[
			'senly-customer-portal__status',
			`senly-customer-portal__status--${tone}`,
		]"
	>
		<slot />
	</Badge>
</template>
