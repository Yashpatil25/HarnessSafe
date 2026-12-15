import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NETWORK, PORT, agentAccount, deployment } from "./config.js";
import { paidApi, publicCatalog } from "./services.js";
import { getBudget, runs, startRun } from "./agent.js";

const app = express();
app.use(express.json());
// The dashboard may be hosted on another origin. Spending is still capped onchain by AgentWallet.
app.use((req, res, next) => {
  res.set({ "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, x-payment" });
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use("/paid", paidApi);

app.get("/api/info", (req, res) =>
  res.json({ network: NETWORK, agent: agentAccount.address, wallet: deployment.wallet, services: publicCatalog() }),
);
app.get("/api/budget", async (req, res, next) => {
  try {
    res.json(await getBudget());
  } catch (e) {
    next(e);
  }
});
app.post("/api/agent/run", (req, res) => {
  const task = typeof req.body?.task === "string" ? req.body.task.trim() : "";
  if (!task || task.length > 500) return res.status(400).json({ error: "task must be 1-500 characters" });
  const run = startRun(task);
  if (!run) return res.status(409).json({ error: "agent is busy with another task" });
  res.status(202).json(run);
});
app.get("/api/agent/runs", (req, res) => res.json([...runs.values()].reverse().slice(0, 20)));
app.get("/api/agent/runs/:id", (req, res) => {
  const run = runs.get(req.params.id);
  run ? res.json(run) : res.status(404).json({ error: "no such run" });
});

// In production one service hosts both: serve the built dashboard (npm run build in web/) if present.
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
if (fs.existsSync(dist)) app.use(express.static(dist));

app.listen(PORT, () => console.log(`HarnessSafe server on http://localhost:${PORT} (${NETWORK}), agent ${agentAccount.address}`));
