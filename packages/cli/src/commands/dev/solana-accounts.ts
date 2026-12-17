export const SOLANA_DEFAULT_RPC_PORT = 8899;
export const SOLANA_DEFAULT_RPC_URL = `http://127.0.0.1:${SOLANA_DEFAULT_RPC_PORT}`;

export const SOLANA_LOCAL_MERCHANT_ADDRESS =
	"HXBndpArF5bEbw9Us9Ef6gTJgLubWLD32C6fo3i6Ruxy" as const;

export const SOLANA_LOCAL_BUYERS = [
	{
		address: "6gb8RfLNmBn3dqKPJYS1mAFhgzVmsJLkTXXgGKH4n5aD",
		secret: "23493f1651be8cb492a5824b5f73011af457b3c7a2b2b9aeff62dadab9bf89ac",
	},
	{
		address: "CQHN3QSAm1pWgG6i8KahquatrybjCx2YJCArGDBkLJAm",
		secret: "282d26c9bb1e9ba12dac6bb8d9a795306c6807576e910dda9922444e9cebfff8",
	},
	{
		address: "EijLFrbmJrhq8gvZH7Ftd55aNMUmRb3A6AmXf28H2CmF",
		secret: "a5142ecf74dfb7db08d06b86872a25c0857f7211ac42b06af61569c40d6fd961",
	},
] as const;

export const buyerSecretFor = (owner: string): string | null =>
	SOLANA_LOCAL_BUYERS.find((buyer) => buyer.address === owner.trim())?.secret ??
	null;
