# HarnessSafe: AI agents with onchain wallets, in a safety harness

**ChainShift 2026 · PS-02 · AI agents with onchain wallets**

AI agents can plan and act, but giving one a wallet today means trusting it with everything in it.
HarnessSafe gives an AI agent its own testnet wallet to pay for APIs per request, while the **owner's rules live in a smart contract**, so a confused or compromised agent physically cannot overspend.

- 🤖 The agent (Gemini) decides which paid API it needs for a task and pays for each call itself.
- 📜 `AgentWallet` (Solidity, Base Sepolia) enforces the owner's policy **onchain**: allowlisted payees, per-payment cap, daily budget, emergency pause.
- 👤 Payments above a threshold are **queued for human approval** in the dashboard (MetaMask).
- 🧾 Every executed payment is **recorded onchain** and shown in the payment log.
- 🌐 Services use an HTTP **402 Payment Required** flow: the API quotes a price + one-time nonce, the agent pays onchain with that nonce, and the API verifies the payment on-chain before serving data.

## Live demo

**https://harnesssafe.onrender.com** (free hosting: the first load after a quiet period takes about a minute)

| Deployed on Base Sepolia (84532) | Address |
|---|---|
| AgentWallet (policy + payment log) | [`0x35f960De5324F72d633077b49A09BC724346BD5C`](https://base-sepolia.blockscout.com/address/0x35f960De5324F72d633077b49A09BC724346BD5C?tab=contract) |
| tUSDC (test token, 6 decimals) | [`0x35781E3d087d1bC02Bd258b017bC8cAB7FD2717D`](https://base-sepolia.blockscout.com/address/0x35781E3d087d1bC02Bd258b017bC8cAB7FD2717D?tab=contract) |
| Agent (the AI's own key) | [`0xB1Bd0D1Dbfa7A58D40f922979f298B36A0e27f20`](https://sepolia.basescan.org/address/0xB1Bd0D1Dbfa7A58D40f922979f298B36A0e27f20) |

Both contracts are source-verified on Sourcify (exact match).

**Try it in 60 seconds** (no wallet needed for the first and third):
1. Click **Weather in Mumbai**: 0.05 tUSDC is under every limit, so the agent pays on its own and the payment appears in the log with a Basescan link.
2. Click **7-day ETH market report**: 2.00 tUSDC is above the 1 tUSDC approval threshold, so the contract holds the payment and the agent waits. Only the owner wallet can approve it.
3. Click **BTC price + alpha signals**: the price is bought, but AgentWallet refuses the payment to the unlisted "alpha" provider (`NotAllowlisted`), and the agent explains why.

## How it meets the PS-02 must-haves

| Must have | Where |
|---|---|
| Spending limits or allowlists enforced onchain | `AgentWallet.pay()`: reverts with `NotAllowlisted`, `OverPerTxLimit` or `OverDailyLimit` ([contracts/contracts/AgentWallet.sol](contracts/contracts/AgentWallet.sol)) |
| Human approval step above a threshold | Payments over `approvalThreshold` become `Pending` requests; only the owner can `approve()` / `reject()` |
| Log of every payment the agent made | Each payment stored onchain (`getPayments()`) + `PaymentMade` events; shown in the dashboard |

## Architecture

```
 ┌───────────────┐  task   ┌──────────────────────────┐  GET /paid/x → 402 {price, nonce}  ┌──────────────────┐
 │  Dashboard    │ ──────▶ │  Agent (Node + Gemini)   │ ─────────────────────────────────▶ │  Paid APIs       │
 │  React + viem │ ◀────── │  agent key = can only    │ ◀── data, after onchain check ──── │  weather, prices,│
 │  owner (MM)   │  steps  │  call AgentWallet.pay()  │   retry with X-Payment {nonce,tx}  │  market report   │
 └──────┬────────┘         └────────────┬─────────────┘                                    └────────┬─────────┘
        │ approve / reject / limits /   │ pay(to, amount, ref=nonce, memo)                          │ verify receipt:
        │ allowlist / pause             ▼                                                           │ PaymentMade(ref)
        │                    ┌──────────────────────────┐                                           │ + tUSDC Transfer
        └──────────────────▶ │  AgentWallet (Base Sep.) │ ──── tUSDC transfer ─────────────────────▶│
                             │  policy + approvals + log │
                             └──────────────────────────┘
```

### What happens on one paid call
1. Agent requests `GET /paid/market-report?q=ethereum` and gets **402** with `{price: 2.00, payTo, nonce}`.
2. Agent calls `AgentWallet.pay(payTo, 2.00, nonce, "market-report")`.
   - payee not allowlisted, over the cap or over the daily budget → **reverts**; the agent reports "blocked by onchain policy".
   - at or below the threshold → paid immediately.
   - above the threshold → `ApprovalRequested`; the agent waits while the owner approves/rejects in the dashboard.
3. Agent retries with `X-Payment: {nonce, txHash}`. The API checks the receipt for a `PaymentMade` with **its nonce** and a real tUSDC `Transfer` to its address, then marks the nonce used (an old tx can't pay for a new request).

### Demo services
| Service | Price | Provider | Demonstrates |
|---|---|---|---|
| `weather` | 0.05 tUSDC | OpenData Labs (allowlisted) | auto-payment |
| `crypto-price` | 0.10 tUSDC | OpenData Labs (allowlisted) | auto-payment |
| `market-report` | 2.00 tUSDC | OpenData Labs (allowlisted) | **human approval** (above 1 tUSDC) |
| `alpha-signals` | 0.50 tUSDC | Unverified provider (**not** allowlisted) | **blocked onchain** |

Default policy: 5 tUSDC per payment, 20 tUSDC per day, approval above 1 tUSDC. The owner can change all of these in the dashboard.

## Repo layout
```
contracts/   Hardhat: AgentWallet.sol, MockUSDC.sol (6-decimal test stablecoin), tests, deploy + key scripts
server/      Express: paid 402 APIs (services.js), Gemini agent (agent.js), REST for the dashboard
web/         Vite + React + viem dashboard (owner connects with MetaMask)
deployments/ Contract addresses + ABIs written by the deploy script
```

## Run it

Requirements: Node 20+, MetaMask.

```bash
# 1. install
cd contracts && npm install && cd ../server && npm install && cd ../web && npm install && cd ..

# 2. keys: creates .env with a deployer key, an agent key and payee addresses
cd contracts && npm run keys
#    then edit ../.env:  OWNER_ADDRESS = your MetaMask address,  GEMINI_API_KEY = key from aistudio.google.com/apikey
#    fund the printed deployer address with Base Sepolia ETH (any Base Sepolia faucet)

# 3. test + deploy (the deploy script also sends gas ETH to the agent and to the owner)
npm test
npm run deploy:base

# 4. run (two terminals)
cd server && npm start          # http://localhost:8787
cd web && npm run dev           # http://localhost:5173
```

### Fully local (no faucet needed)
```bash
cd contracts && npm run node                 # terminal 1: local chain
cd contracts && npm run deploy:local         # owner = Hardhat account #0
cd server && NETWORK=localhost npm start     # terminal 2
cd web && VITE_NETWORK=localhost npm run dev # terminal 3
cd server && NETWORK=localhost PORT=8788 npm run smoke   # end-to-end check of the payment rails
```

## Host it (one free Render service)

`render.yaml` deploys the API, the paid demo services and the dashboard as one web service: Express serves `web/dist` next to the API.

1. On render.com: **New → Blueprint**, then pick this repo.
2. Fill in the two secrets it asks for: `AGENT_PRIVATE_KEY` and `GEMINI_API_KEY`.
3. Open `https://<service>.onrender.com`. On the free plan the service sleeps when idle, so the first load takes about a minute.

## Security notes
- The agent key can only call `pay()`; limits, allowlist, approvals, pause and withdrawals are `onlyOwner`.
- Custom errors for every rule; checks-effects-interactions + `ReentrancyGuard`; `SafeERC20` transfers.
- Each payment carries a service-issued `ref` that can be used only once onchain (`RefAlreadyUsed`), and the API also burns its nonce after use.
- Approving a request re-checks the allowlist, so revoking a payee also kills its pending requests.
- Testnet only. Keys in `.env` are throwaway testnet keys and are git-ignored.

## Limitations / next steps
- One agent per wallet; agent runs are processed one at a time (single key, no nonce races).
- `getPayments()` returns the whole history; add pagination for long-lived wallets.
- Next: per-service budgets, EIP-3009 / x402-standard payment headers, session keys via ERC-4337 smart accounts.
