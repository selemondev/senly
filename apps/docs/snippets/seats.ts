import { billing } from "./billing";

type Team = { itemId: string; seats: number };

export async function startTeam(
	customerId: string,
	teamId: string,
	members: string[],
) {
	const subscription = await billing.subscriptions.create(
		{
			customer_id: customerId,
			items: [{ price_id: "price_team_seat", quantity: members.length }],
			collection_method: "SEND_INVOICE",
			days_until_due: 14,
		},
		{ idempotencyKey: `team-${customerId}-${teamId}` },
	);
	const item = subscription.items[0];
	if (!item) throw new Error("Team plan has no seat item");
	for (const [index, userId] of members.entries())
		await giveSeat(item.id, userId, index + 1);
	return item.id;
}

export async function addMember(team: Team, userId: string) {
	await setSeats(team);
	return giveSeat(team.itemId, userId, team.seats);
}

export async function removeMember(team: Team, seatId: string) {
	await billing.subscriptionItems.seats.revoke({ id: team.itemId, seatId });
	await setSeats(team);
}

function setSeats({ itemId, seats }: Team) {
	return billing.subscriptionItems.update({ id: itemId, quantity: seats });
}

function giveSeat(itemId: string, userId: string, seatNumber: number) {
	return billing.subscriptionItems.seats.assign(
		{
			id: itemId,
			external_seat_id: userId,
		},
		{ idempotencyKey: `seat-${itemId}-${userId}-${seatNumber}` },
	);
}
