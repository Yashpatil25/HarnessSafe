import { BaseError, ContractFunctionRevertedError, formatUnits, parseEventLogs } from "viem";
import { PORT, agentAccount, agentClient, deployment, publicClient, walletContract } from "./config.js";
import { catalog } from "./services.js";

const API = `http://127.0.0.1:${PORT}/paid`;
const APPROVAL_TIMEOUT_MS = 10 * 60_000;
const MAX_TURNS = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (functionName, args = []) => publicClient.readContract({ ...walletContract, functionName, args });

// Pays one 402 challenge through AgentWallet. The contract decides: pay now, queue for approval, or revert.
async function payFor(name, ch, log) {
  log("pay", `${name} costs ${ch.price} tUSDC. Paying ${catalog[name]?.provider ?? ch.payTo} through AgentWallet`);
  let hash;
  try {
    const { request } = await publicClient.simulateContract({
      ...walletContract, functionName: "pay", args: [ch.payTo, BigInt(ch.amount), ch.nonce, name], account: agentAccount,
    });
    hash = await agentClient.writeContract(request);
  } catch (e) {
    const revert = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    if (revert?.data?.errorName) {
      log("blocked", `AgentWallet refused the payment: ${revert.data.errorName}`);
      return { blocked: revert.data.errorName };
    }
    log("error", `Payment could not be sent: ${e.shortMessage ?? e.message}`);
    return { error: "payment could not be sent", detail: e.shortMessage ?? e.message };
  }

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const events = parseEventLogs({ abi: walletContract.abi, logs: receipt.logs });
  if (events.some((e) => e.eventName === "PaymentMade")) {
    log("paid", `Paid ${ch.price} tUSDC`, { txHash: hash });
    return { txHash: hash };
  }

  const { requestId } = events.find((e) => e.eventName === "ApprovalRequested").args;
  log("approval", `${ch.price} tUSDC is above the approval threshold. Waiting for the owner to approve request #${requestId}…`, {
    txHash: hash, requestId: requestId.toString(),
  });
  for (const end = Date.now() + APPROVAL_TIMEOUT_MS; Date.now() < end; await sleep(3000)) {
    const { status } = await read("getRequest", [requestId]);
    if (status === 3) {
      log("rejected", `Owner rejected request #${requestId}`);
      return { rejected: true };
    }
    if (status === 2) {
      const [ev] = await publicClient.getContractEvents({
        ...walletContract, eventName: "PaymentMade", args: { ref: ch.nonce }, fromBlock: receipt.blockNumber,
      });
      log("paid", `Owner approved request #${requestId}. Paid ${ch.price} tUSDC`, { txHash: ev.transactionHash });
      return { txHash: ev.transactionHash };
    }
  }
  log("timeout", `No owner decision on request #${requestId} within 10 minutes`);
  return { timeout: true };
}

export async function callPaidApi(name, query, log) {
  const url = `${API}/${encodeURIComponent(name)}?q=${encodeURIComponent(query ?? "")}`;
  const first = await fetch(url);
  if (first.status !== 402) return first.json();
  const ch = await first.json();
  const payment = await payFor(name, ch, log);
  if (!payment.txHash) return { error: "payment not completed", ...payment };
  const proof = { headers: { "x-payment": JSON.stringify({ nonce: ch.nonce, txHash: payment.txHash }) } };
  let res = await fetch(url, proof);
  let body = await res.json();
  if (body.retryWithSameProof) {
    log("info", `${name} upstream hiccup (${body.error}); retrying with the same payment, no new charge`);
    await new Promise((r) => setTimeout(r, 3000));
    res = await fetch(url, proof);
    body = await res.json();
  }
  log(res.ok ? "data" : "error", res.ok ? `Received ${name} data` : `${name} failed after payment: ${body.error}`);
  return body;
}

export async function getBudget() {
  const [bal, remaining, perTx, threshold, paused] = await Promise.all([
    publicClient.readContract({
      address: deployment.token, abi: deployment.abi.MockUSDC, functionName: "balanceOf", args: [walletContract.address],
    }),
    read("remainingToday"), read("perTxLimit"), read("approvalThreshold"), read("paused"),
  ]);
  const f = (x) => `${formatUnits(x, 6)} tUSDC`;
  return { balance: f(bal), remainingToday: f(remaining), perTxLimit: f(perTx), approvalThreshold: f(threshold), paused };
}

// ------------------------------------------------------------------ Gemini planner

const systemInstruction = () => `You are an autonomous AI agent with your own onchain wallet (AgentWallet on Base Sepolia, paying in tUSDC).
You answer the user's task by buying data from pay-per-request APIs. Every call costs money, so only buy what the task needs and never buy the same thing twice.
Available paid services:
${Object.entries(catalog).map(([n, s]) => `- ${n}: ${s.description}. Price ${s.price} tUSDC. Provider: ${s.provider}. query = ${s.query}`).join("\n")}
Your human owner controls the wallet onchain: payees must be allowlisted, payments are capped per transaction and per day,
and payments above the approval threshold wait for the owner's approval. If a payment is blocked, rejected or times out, do not retry it:
explain what happened and answer with what you have. Finish with a short, clear answer and a one-line summary of what you spent.`;

const tools = [{
  functionDeclarations: [
    {
      name: "call_paid_api",
      description: "Buy one response from a paid API. Payment happens onchain automatically.",
      parameters: {
        type: "OBJECT",
        properties: {
          service: { type: "STRING", enum: Object.keys(catalog) },
          query: { type: "STRING", description: "Input for the service, see the service list" },
        },
        required: ["service", "query"],
      },
    },
    { name: "get_budget", description: "Read the wallet balance, remaining daily budget, limits and pause state." },
  ],
}];

async function gemini(contents) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set in .env");
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  let r;
  for (let attempt = 1; ; attempt++) {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction() }] }, contents, tools,
        generationConfig: { thinkingConfig: { thinkingLevel: "low" } }, // full thinking took 30-40s per step
      }),
      signal: AbortSignal.timeout(60_000),
    });
    // Gemini's free tier often answers 503/429 under load; a short backoff usually clears it.
    if (r.ok || ![429, 500, 503].includes(r.status) || attempt === 4) break;
    await sleep(2000 * attempt);
  }
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const content = (await r.json()).candidates?.[0]?.content;
  if (!content?.parts) throw new Error("Gemini returned no content");
  return content;
}

async function runTool(name, args, log) {
  if (name === "get_budget") return getBudget();
  if (name === "call_paid_api") return callPaidApi(args.service, args.query, log);
  return { error: `unknown tool ${name}` };
}

async function runAgent(task, log) {
  const contents = [{ role: "user", parts: [{ text: task }] }];
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const content = await gemini(contents);
    contents.push(content); // pushed back unchanged so Gemini's thought signatures survive
    const calls = content.parts.filter((p) => p.functionCall).map((p) => p.functionCall);
    if (!calls.length) return content.parts.map((p) => p.text ?? "").join("").trim();
    const parts = [];
    for (const call of calls) {
      const a = call.args ?? {};
      log("think", call.name === "call_paid_api" ? `Decided to buy ${a.service} for "${a.query}"` : "Checking the remaining budget");
      const result = await runTool(call.name, call.args ?? {}, log);
      parts.push({ functionResponse: { id: call.id, name: call.name, response: { result } } });
    }
    contents.push({ role: "user", parts });
  }
  return "Stopped: too many steps.";
}

// ------------------------------------------------------------------ runs (in memory)

export const runs = new Map();
let busy = false; // one agent key: runs are serialized so nonces never collide

export function startRun(task) {
  if (busy) return null;
  busy = true;
  const run = { id: String(runs.size + 1), task, status: "running", steps: [], answer: null, startedAt: Date.now() };
  runs.set(run.id, run);
  const log = (type, text, extra = {}) => run.steps.push({ at: Date.now(), type, text, ...extra });
  log("start", `Task received: ${task}`);
  runAgent(task, log)
    .then((answer) => Object.assign(run, { answer, status: "done" }))
    .catch((e) => {
      run.status = "error";
      log("error", e.message);
    })
    .finally(() => (busy = false));
  return run;
}
