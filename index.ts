import { type PublicClient, encodeFunctionData } from "viem";
import { erc20Abi, erc4626Abi } from "./abis";
import type { DepositParams, Transaction } from "./types";

// Re-export types for convenience
export type { DepositParams, Transaction };

export class NotEnoughBalanceError extends Error {
    constructor() {
        super("Not enough balance");
    }
}

export class MissingAllowanceError extends Error {
    constructor() {
        super("Not enough allowance");
    }
}

export class AmountExceedsMaxDepositError extends Error {
    constructor() {
        super("Amount exceeds max deposit");
    }
}

/**
 * Deposit an amount of an asset into a given vault.
 *
 * @throws {NotEnoughBalanceError} if the wallet does not have enough balance to deposit the amount
 * @throws {MissingAllowanceError} if the wallet does not have enough allowance to deposit the amount
 * @throws {AmountExceedsMaxDepositError} if the amount exceeds the max deposit
 */
export async function deposit(
    client: PublicClient,
    { wallet, vault, amount }: DepositParams,
): Promise<Transaction> {
    // Get the underlying asset address
    const asset = await client.readContract({
        address: vault,
        abi: erc4626Abi,
        functionName: "asset",
    });

    // Check balance, allowance, and maxDeposit in parallel
    const [balance, allowance, maxDeposit] = await Promise.all([
        client.readContract({
            address: asset,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [wallet],
        }),
        client.readContract({
            address: asset,
            abi: erc20Abi,
            functionName: "allowance",
            args: [wallet, vault],
        }),
        client.readContract({
            address: vault,
            abi: erc4626Abi,
            functionName: "maxDeposit",
            args: [wallet],
        }),
    ]);

    if (balance < amount) {
        throw new NotEnoughBalanceError();
    }

    if (allowance < amount) {
        throw new MissingAllowanceError();
    }

    if (amount > maxDeposit) {
        throw new AmountExceedsMaxDepositError();
    }

    // Encode the deposit function call
    const data = encodeFunctionData({
        abi: erc4626Abi,
        functionName: "deposit",
        args: [amount, wallet],
    });

    // Estimate gas for the transaction
    const gas = await client.estimateGas({
        account: wallet,
        to: vault,
        data,
        value: 0n,
    });

    return {
        data,
        from: wallet,
        to: vault,
        value: 0n,
        gas,
    };
}