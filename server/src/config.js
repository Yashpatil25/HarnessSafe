import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, hardhat } from "viem/chains";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
loadEnv({ path: path.join(root, ".env"), quiet: true });

export const NETWORK = process.env.NETWORK || "baseSepolia";
export const PORT = Number(process.env.PORT || 8787);
export const deployment = JSON.parse(fs.readFileSync(path.join(root, "deployments", `${NETWORK}.json`), "utf8"));

const local = NETWORK === "localhost";
const chain = local ? hardhat : baseSepolia;
const rpc = local ? "http://127.0.0.1:8545" : process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";

if (!process.env.AGENT_PRIVATE_KEY) throw new Error("AGENT_PRIVATE_KEY missing in .env");
export const publicClient = createPublicClient({ chain, transport: http(rpc) });
export const agentAccount = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);
export const agentClient = createWalletClient({ account: agentAccount, chain, transport: http(rpc) });

export const walletContract = { address: deployment.wallet, abi: deployment.abi.AgentWallet };
export const sameAddress = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
