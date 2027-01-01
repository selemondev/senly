import { billing } from "./billing";

const COURSE_PRODUCT = "prod_field_guide";
const COURSE_PRICE = "price_field_guide";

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

export async function buyCourse(customerId: string) {
	const checkout = await billing.checkout.sessions.create(
		{
			mode: "PAYMENT",
			customer_id: customerId,
			checkout: { base_url: "https://shop.example.com" },
			line_items: [{ price_id: COURSE_PRICE, quantity: 1 }],
			success_url: "/library",
			cancel_url: "/course",
		},
		{ idempotencyKey: `course-${customerId}` },
	);
	return checkout.url;
}

export async function courseKey(customerId: string) {
	const { data } = await billing.licenseKeys.list({
		customer_id: customerId,
		status: "GRANTED",
	});
	return data[0]?.display_key ?? null;
}
