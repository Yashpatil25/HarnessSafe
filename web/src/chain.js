import { createPublicClient, createWalletClient, custom, formatUnits, http } from "viem";
import { baseSepolia, hardhat } from "viem/chains";

const deployments = import.meta.glob("../../deployments/*.json", { eager: true, import: "default" });
export const NETWORK = import.meta.env.VITE_NETWORK || "baseSepolia";
export const dep = deployments[`../../deployments/${NETWORK}.json`];
export const API = import.meta.env.VITE_API_URL || "";

const local = NETWORK === "localhost";
export const chain = local ? hardhat : baseSepolia;
export const explorer = local ? null : "https://sepolia.basescan.org";
export const pub = createPublicClient({
  chain,
  transport: http(local ? "http://127.0.0.1:8545" : import.meta.env.VITE_RPC_URL || undefined),
});

export const walletC = dep && { address: dep.wallet, abi: dep.abi.AgentWallet };
export const tokenC = dep && { address: dep.token, abi: dep.abi.MockUSDC };
export const fmt = (x) => Number(formatUnits(x ?? 0n, 6)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
export const txUrl = (h) => explorer && `${explorer}/tx/${h}`;
export const addrUrl = (a) => explorer && `${explorer}/address/${a}`;

export async function readState(payees) {
  const r = (functionName, args) => pub.readContract({ ...walletC, functionName, args });
  const [balance, perTx, daily, threshold, remaining, paused, owner, agent, payments, requests, allowed] = await Promise.all([
    pub.readContract({ ...tokenC, functionName: "balanceOf", args: [dep.wallet] }),
    r("perTxLimit"), r("dailyLimit"), r("approvalThreshold"), r("remainingToday"), r("paused"),
    r("owner"), r("agent"), r("getPayments"), r("getRequests"),
    Promise.all(payees.map((p) => r("allowlisted", [p]))),
  ]);
  return {
    balance, perTx, daily, threshold, remaining, paused, owner, agent, payments, requests,
    allowlist: Object.fromEntries(payees.map((p, i) => [p.toLowerCase(), allowed[i]])),
  };
}

export async function connectWallet() {
  if (!window.ethereum) throw new Error("Install MetaMask (or another browser wallet) to act as the owner");
  const wc = createWalletClient({ chain, transport: custom(window.ethereum) });
  const [account] = await wc.requestAddresses();
  try {
    await wc.switchChain({ id: chain.id });
  } catch {
    await wc.addChain({ chain });
  }
  return { wc, account };
}
