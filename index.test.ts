import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
    createPublicClient,
    createWalletClient,
    http,
    parseEther,
    type PublicClient,
    type WalletClient,
    defineChain,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { spawn, type Subprocess } from "bun";
import { toFunctionSelector } from "viem";
import {
    deposit,
    NotEnoughBalanceError,
    MissingAllowanceError,
    AmountExceedsMaxDepositError,
} from "./index";
import { erc20Abi, erc4626Abi } from "./abis";

// Anvil default mnemonic (always the same)
const ANVIL_MNEMONIC =
    "test test test test test test test test test test test junk";

// Derive the first account (index 0) from the mnemonic
const account = mnemonicToAccount(ANVIL_MNEMONIC);

// Function selector for ERC4626 deposit(uint256,address)
const DEPOSIT_SELECTOR = toFunctionSelector("deposit(uint256,address)");

const anvilChain = defineChain({
    id: 31337,
    name: "Anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
        default: { http: ["http://127.0.0.1:8545"] },
    },
});

// Load compiled bytecode from Forge output
import mockTokenJson from "./out/MockToken.sol/MockToken.json";
import mockVaultJson from "./out/MockVault.sol/MockVault.json";

const mockTokenBytecode = mockTokenJson.bytecode.object as `0x${string}`;
const mockVaultBytecode = mockVaultJson.bytecode.object as `0x${string}`;

let anvilProcess: Subprocess | null = null;
let client: PublicClient;
let walletClient: WalletClient;
let tokenAddress: `0x${string}`;
let vaultAddress: `0x${string}`;

async function waitForAnvil(maxAttempts = 30): Promise<void> {
    for (let i = 0; i < maxAttempts; i++) {
        try {
            const response = await fetch("http://127.0.0.1:8545", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    method: "eth_blockNumber",
                    params: [],
                    id: 1,
                }),
            });
            if (response.ok) return;
        } catch {
            // Not ready yet
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Anvil failed to start");
}

beforeAll(async () => {
    anvilProcess = spawn(["anvil", "--port", "8545"], {
        stdout: "ignore",
        stderr: "ignore",
    });

    await waitForAnvil();

    client = createPublicClient({
        chain: anvilChain,
        transport: http(),
    });

    walletClient = createWalletClient({
        account,
        chain: anvilChain,
        transport: http(),
    });

    // Deploy MockToken
    const tokenDeployHash = await walletClient.deployContract({
        abi: erc20Abi,
        bytecode: mockTokenBytecode,
        account,
        chain: anvilChain,
    });
    const tokenReceipt = await client.waitForTransactionReceipt({
        hash: tokenDeployHash,
    });
    tokenAddress = tokenReceipt.contractAddress!;

    // Deploy MockVault
    const vaultDeployHash = await walletClient.deployContract({
        abi: erc4626Abi,
        bytecode: mockVaultBytecode,
        args: [tokenAddress],
        account,
        chain: anvilChain,
    });
    const vaultReceipt = await client.waitForTransactionReceipt({
        hash: vaultDeployHash,
    });
    vaultAddress = vaultReceipt.contractAddress!;
});

afterAll(() => {
    if (anvilProcess) {
        anvilProcess.kill();
    }
});

describe("deposit", () => {
    it("should successfully create a deposit transaction when all conditions are met", async () => {
        const depositAmount = parseEther("100");

        // Mint tokens to wallet
        let hash = await walletClient.writeContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: "mint",
            args: [account.address, depositAmount],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash });

        // Approve vault to spend tokens
        hash = await walletClient.writeContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: "approve",
            args: [vaultAddress, depositAmount],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash });

        const tx = await deposit(client, {
            wallet: account.address,
            vault: vaultAddress,
            amount: depositAmount,
        });

        expect(tx.from).toBe(account.address);
        expect(tx.to).toBe(vaultAddress);
        expect(tx.value).toBe(0n);
        expect(tx.gas).toBeGreaterThan(0n);
        expect(tx.data).toStartWith(DEPOSIT_SELECTOR);
    });

    it("should throw NotEnoughBalanceError when wallet has insufficient balance", async () => {
        const emptyWallet =
            "0x0000000000000000000000000000000000000001" as const;

        expect(
            deposit(client, {
                wallet: emptyWallet,
                vault: vaultAddress,
                amount: parseEther("100"),
            }),
        ).rejects.toThrow(NotEnoughBalanceError);
    });

    it("should throw MissingAllowanceError when wallet has insufficient allowance", async () => {
        const depositAmount = parseEther("50");

        // Mint tokens but don't approve
        const hash = await walletClient.writeContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: "mint",
            args: [account.address, depositAmount],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash });

        // Reset allowance to 0
        const hash2 = await walletClient.writeContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: "approve",
            args: [vaultAddress, 0n],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash: hash2 });

        expect(
            deposit(client, {
                wallet: account.address,
                vault: vaultAddress,
                amount: depositAmount,
            }),
        ).rejects.toThrow(MissingAllowanceError);
    });

    it("should throw AmountExceedsMaxDepositError when amount exceeds max deposit", async () => {
        const depositAmount = parseEther("100");
        const maxDeposit = parseEther("10");

        // Mint tokens
        let hash = await walletClient.writeContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: "mint",
            args: [account.address, depositAmount],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash });

        // Approve vault
        hash = await walletClient.writeContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: "approve",
            args: [vaultAddress, depositAmount],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash });

        // Set max deposit to a low value
        hash = await walletClient.writeContract({
            address: vaultAddress,
            abi: erc4626Abi,
            functionName: "setMaxDeposit",
            args: [maxDeposit],
            account,
            chain: anvilChain,
        });
        await client.waitForTransactionReceipt({ hash });

        expect(
            deposit(client, {
                wallet: account.address,
                vault: vaultAddress,
                amount: depositAmount,
            }),
        ).rejects.toThrow(AmountExceedsMaxDepositError);
    });
});

describe("Error classes", () => {
    it("NotEnoughBalanceError has correct message", () => {
        const error = new NotEnoughBalanceError();
        expect(error.message).toBe("Not enough balance");
        expect(error).toBeInstanceOf(Error);
    });

    it("MissingAllowanceError has correct message", () => {
        const error = new MissingAllowanceError();
        expect(error.message).toBe("Not enough allowance");
        expect(error).toBeInstanceOf(Error);
    });

    it("AmountExceedsMaxDepositError has correct message", () => {
        const error = new AmountExceedsMaxDepositError();
        expect(error.message).toBe("Amount exceeds max deposit");
        expect(error).toBeInstanceOf(Error);
    });
});
