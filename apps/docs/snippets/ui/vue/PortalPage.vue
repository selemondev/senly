<script setup lang="ts">
import { CustomerPortal, createCustomerPortalClient } from "@senlys/vue";
import { onBeforeUnmount, shallowRef, watch } from "vue";

const props = defineProps<{ token: string }>();
const client = shallowRef(
	createCustomerPortalClient({ apiURL: "/api/billing", token: props.token }),
);

watch(
	() => props.token,
	(token) => {
		client.value.destroy();
		client.value = createCustomerPortalClient({
			apiURL: "/api/billing",
			token,
		});
	},
);

onBeforeUnmount(() => client.value.destroy());
</script>

<template>
	<CustomerPortal :client="client" />
</template>
