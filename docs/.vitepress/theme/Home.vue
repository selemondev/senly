<script setup lang="ts">
import Footer from "@components/oss/Footer.vue";
import Spacer from "@components/shared/Spacer.vue";

import Batteries from "./home/Batteries.vue";
import ChargeModels from "./home/ChargeModels.vue";
import HomeHero from "./home/HomeHero.vue";
import HowItWorks from "./home/HowItWorks.vue";
import OpenSource from "./home/OpenSource.vue";
import Ownership from "./home/Ownership.vue";
import PluginPlayground from "./home/PluginPlayground.vue";
import Reliability from "./home/Reliability.vue";
import StudioShowcase from "./home/StudioShowcase.vue";
import WhySenly from "./home/WhySenly.vue";
</script>

<template>
	<main id="main">
		<HomeHero />
		<WhySenly />
		<HowItWorks />
		<ChargeModels />
		<Reliability />
		<StudioShowcase />
		<PluginPlayground />
		<Batteries />
		<Ownership />
		<OpenSource />
	</main>
	<Spacer />
	<Footer
		heading="Start billing this afternoon."
		subheading="Install Senly, create a price and open your first checkout."
		button-text="Read the guide"
		button-link="/guide/"
	/>
</template>
