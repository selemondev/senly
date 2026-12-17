<script lang="ts">
	import Checkout from "../../src/components/checkout/Checkout.svelte";
	import PrepaidCredits from "../../src/components/checkout/PrepaidCredits.svelte";

	let email = $state("");
	let discountOpen = $state(false);
	let phoneNumber = $state("");
</script>

<Checkout
	merchant={{ name: "Acme" }}
	product={{ name: "Pro" }}
	price="KES 100"
	total="KES 100"
	onApplyDiscount={() => {}}
	bind:email
	bind:discountOpen
/>
<PrepaidCredits balance={100} bind:phoneNumber />
<output data-testid="bound">{email}|{discountOpen}|{phoneNumber}</output>
<button type="button" onclick={() => (email = "host@example.com")}>Set email</button>
