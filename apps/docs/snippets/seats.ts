import { billing } from "./billing";

// seats is the team size after the change
type Team = { itemId: string; seats: number };

// Admin starts the Team plan (KES 500 per seat) for current members
export async function startTeam(customerId: string, members: string[]) {
	const subscription = await billing.subscriptions.create({
		customer_id: customerId,
		items: [{ price_id: "price_team_seat", quantity: members.length }],
	});
	const item = subscription.items[0];
	if (!item) throw new Error("Team plan has no seat item");
	for (const userId of members) await giveSeat(item.id, userId);
	return item.id;
}

// Someone joins: bill the bigger team, then give them a seat
export async function addMember(team: Team, userId: string) {
	await setSeats(team);
	return giveSeat(team.itemId, userId);
}

// Someone leaves: free their seat, then bill the smaller team
export async function removeMember(team: Team, seatId: string) {
	await billing.$api.subscriptionItems.seats.revoke({
		params: { id: team.itemId, seatId },
	});
	await setSeats(team);
}

function setSeats({ itemId, seats }: Team) {
	return billing.$api.subscriptionItems.update({
		params: { id: itemId },
		body: { quantity: seats },
	});
}

function giveSeat(itemId: string, userId: string) {
	return billing.$api.subscriptionItems.seats.assign({
		params: { id: itemId },
		body: { external_seat_id: userId },
	});
}
