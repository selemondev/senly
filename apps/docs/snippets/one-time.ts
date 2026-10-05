import { billing } from "./billing";

// Acme Field Guide, KES 2,500 paid once
const COURSE_PRODUCT = "prod_field_guide";
const COURSE_PRICE = "price_field_guide";

// Run once: every paid order of the guide grants an ACME-… course key
export async function setupCourseAccess() {
	const access = await billing.benefits.create({
		type: "LICENSE_KEYS",
		name: "Field Guide access",
		slug: "field-guide-access",
		properties: { prefix: "ACME" },
	});
	await billing.products.benefits.attach({
		id: COURSE_PRODUCT,
		benefit_id: access.id,
	});
}

// Buyer clicks "Buy course"
export async function buyCourse(customerId: string) {
	const checkout = await billing.checkout.sessions.create({
		mode: "PAYMENT",
		customer_id: customerId,
		line_items: [{ price_id: COURSE_PRICE, quantity: 1 }],
		success_url: "/library",
		cancel_url: "/course",
	});
	return checkout.url;
}

// On /library: Senly granted the key when payment cleared, so read it back
export async function courseKey(customerId: string) {
	const { data } = await billing.licenseKeys.list({
		customer_id: customerId,
		status: "GRANTED",
	});
	return data[0]?.display_key ?? null;
}
