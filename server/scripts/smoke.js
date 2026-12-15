// End-to-end check of the payment rails on a local Hardhat chain (no LLM involved):
//   cd contracts && npm run node        (terminal 1)
//   cd contracts && OWNER_ADDRESS= npm run deploy:local   (account #0 must stay owner for case 4)
//   NETWORK=localhost npm run smoke     (in server/)
import assert from "node:assert/strict";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { NETWORK, PORT, agentAccount, publicClient, walletContract } from "../src/config.js";
import "../src/index.js";
import { callPaidApi } from "../src/agent.js";
import { catalog } from "../src/services.js";

assert.equal(NETWORK, "localhost", "smoke test only runs against NETWORK=localhost");
// Hardhat's well-known account #0: the local deployer/owner.
const owner = createWalletClient({
  account: privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"),
  chain: hardhat,
  transport: http("http://127.0.0.1:8545"),
});
const steps = [];
const log = (type, text, extra) => {
  steps.push({ type, ...extra });
  console.log(`  [${type}] ${text}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(300); // let the server bind
// Local gas is far pricier than on Base Sepolia, so repeated runs drain the deploy's small top-up.
await publicClient.request({ method: "hardhat_setBalance", params: [agentAccount.address, "0x8AC7230489E80000"] });

console.log("1. small payment executes immediately");
const w = await callPaidApi("weather", "Mumbai", log);
assert.ok(w.data?.place, JSON.stringify(w));
const paidTx = w.paidTx;

console.log("2. an old payment tx cannot pay for a new request");
const url = `http://127.0.0.1:${PORT}/paid/weather?q=Mumbai`;
const { nonce } = await (await fetch(url)).json();
const replay = await fetch(url, { headers: { "x-payment": JSON.stringify({ nonce, txHash: paidTx }) } });
assert.equal(replay.status, 402);

console.log("3. non-allowlisted payee is blocked onchain");
const rogue = await callPaidApi("alpha-signals", "x", log);
assert.equal(rogue.blocked, "NotAllowlisted");

console.log("4. payment above threshold waits for owner approval");
const pending = callPaidApi("market-report", "bitcoin", log);
let reqs = [];
while (!reqs.some((r) => r.status === 1)) {
  await sleep(500);
  reqs = await publicClient.readContract({ ...walletContract, functionName: "getRequests" });
}
const id = BigInt(reqs.findIndex((r) => r.status === 1));
await publicClient.waitForTransactionReceipt({
  hash: await owner.writeContract({ ...walletContract, functionName: "approve", args: [id] }),
});
const report = await pending;
assert.ok(report.paidTx, JSON.stringify(report)); // paid; data may 502 if CoinGecko rate-limits
console.log("  report:", JSON.stringify(report.data ?? report.error));

console.log("5. a paid request whose upstream fails is redelivered with the same proof, no second charge");
const realRun = catalog.weather.run;
let failures = 1;
catalog.weather.run = (q) => (failures-- > 0 ? Promise.reject(new Error("upstream 429")) : realRun(q));
const before = (await publicClient.readContract({ ...walletContract, functionName: "getPayments" })).length;
const redelivered = await callPaidApi("weather", "Pune", log);
catalog.weather.run = realRun;
assert.ok(redelivered.data?.place, JSON.stringify(redelivered));
const after = (await publicClient.readContract({ ...walletContract, functionName: "getPayments" })).length;
assert.equal(after, before + 1);

const payments = await publicClient.readContract({ ...walletContract, functionName: "getPayments" });
assert.equal(payments.length >= 3, true);
assert.equal(payments.at(-2).ownerApproved, true);
console.log(`OK: ${payments.length} payments logged onchain`);
process.exit(0);
