import { useCallback, useEffect, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { API, NETWORK, addrUrl, connectWallet, dep, fmt, pub, readState, short, tokenC, txUrl, walletC } from "./chain.js";

const EXAMPLES = [
  "What's the weather in Mumbai right now?",
  "Should I buy ethereum this week? Get me a proper 7-day market report.",
  "Get today's bitcoin price and also buy the hottest alpha trading signals.",
];
const ICON = { start: "▶", think: "🧠", pay: "💸", paid: "✅", approval: "⏳", rejected: "✋", blocked: "⛔", timeout: "⌛", data: "📦", info: "🔁", error: "⚠️" };

const Ext = ({ href, children }) => (href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>);

export default function App() {
  const [info, setInfo] = useState(null);
  const [state, setState] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const [run, setRun] = useState(null);
  const [task, setTask] = useState("");
  const [limits, setLimits] = useState(null);

  const refresh = useCallback(
    () => readState([dep.service, dep.rogue]).then(setState).catch((e) => setMsg({ ok: false, text: `Chain read failed: ${e.shortMessage ?? e.message}` })),
    [],
  );

  useEffect(() => {
    if (!dep) return;
    fetch(`${API}/api/info`).then((r) => r.json()).then(setInfo).catch(() => setInfo({ offline: true, services: [] }));
    fetch(`${API}/api/agent/runs`).then((r) => r.json()).then((rs) => rs[0] && setRun(rs[0])).catch(() => {});
    refresh();
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (state && !limits) setLimits({ perTx: formatUnits(state.perTx, 6), daily: formatUnits(state.daily, 6), threshold: formatUnits(state.threshold, 6) });
  }, [state, limits]);

  useEffect(() => {
    if (run?.status !== "running") return;
    const t = setInterval(() => fetch(`${API}/api/agent/runs/${run.id}`).then((r) => r.json()).then(setRun).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [run?.id, run?.status]);

  if (!dep) return <div className="empty">No deployment for “{NETWORK}”. Run <code>npm run deploy:base</code> in contracts/ first.</div>;

  const isOwner = wallet && state && wallet.account.toLowerCase() === state.owner.toLowerCase();
  const services = info?.services ?? [];
  const providerOf = (addr) => services.find((s) => s.payTo.toLowerCase() === addr.toLowerCase())?.provider ?? short(addr);

  async function send(label, contract, functionName, args = []) {
    setBusy(label);
    setMsg(null);
    try {
      const hash = await wallet.wc.writeContract({ ...contract, functionName, args, account: wallet.account, chain: pub.chain });
      await pub.waitForTransactionReceipt({ hash });
      setMsg({ ok: true, text: `${label}: confirmed`, hash });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: `${label}: ${e.shortMessage ?? e.message}` });
    } finally {
      setBusy(null);
    }
  }

  async function connect() {
    try {
      setWallet(await connectWallet());
    } catch (e) {
      setMsg({ ok: false, text: e.shortMessage ?? e.message });
    }
  }

  async function startRun(text) {
    const t = (text ?? task).trim();
    if (!t) return;
    setMsg(null);
    const r = await fetch(`${API}/api/agent/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: t }) });
    const body = await r.json();
    r.ok ? setRun(body) : setMsg({ ok: false, text: body.error });
  }

  function saveLimits(e) {
    e.preventDefault();
    try {
      send("Update limits", walletC, "setLimits", [parseUnits(limits.perTx, 6), parseUnits(limits.daily, 6), parseUnits(limits.threshold, 6)]);
    } catch {
      setMsg({ ok: false, text: "Limits must be numbers" });
    }
  }

  const pending = state?.requests.map((r, id) => ({ ...r, id })).filter((r) => r.status === 1) ?? [];
  const spent = state ? state.daily - state.remaining : 0n;
  const spentPct = state && state.daily > 0n ? Number((spent * 100n) / state.daily) : 0;
  const ownerOnly = !isOwner ? "Connect the owner wallet to change this" : undefined;

  return (
    <div className="page">
      <header>
        <div>
          <h1>🛡️ HarnessSafe</h1>
          <p className="muted">An AI agent with its own wallet, in a safety harness you control onchain.</p>
        </div>
        <div className="row">
          <span className="badge">{NETWORK === "localhost" ? "Local chain" : "Base Sepolia"}</span>
          {wallet ? (
            <span className={`badge ${isOwner ? "ok" : ""}`}>{isOwner ? "Owner · " : ""}{short(wallet.account)}</span>
          ) : (
            <button onClick={connect}>Connect wallet</button>
          )}
        </div>
      </header>

      {msg && (
        <div className={`toast ${msg.ok ? "ok" : "bad"}`} onClick={() => setMsg(null)}>
          {msg.text} {msg.hash && <Ext href={txUrl(msg.hash)}>view tx</Ext>}
        </div>
      )}
      {info?.offline && <div className="toast bad">Agent server is offline. Start it with <code>npm start</code> in server/.</div>}

      <section className="stats">
        <Stat label="Wallet balance" value={state ? `${fmt(state.balance)} tUSDC` : "…"} sub={<Ext href={addrUrl(dep.wallet)}>{short(dep.wallet)}</Ext>} />
        <Stat label="Spent today" value={state ? `${fmt(spent)} / ${fmt(state.daily)}` : "…"}
          sub={<div className="bar"><div style={{ width: `${Math.min(spentPct, 100)}%` }} /></div>} />
        <Stat label="Per-payment cap" value={state ? `${fmt(state.perTx)} tUSDC` : "…"} sub="hard limit, enforced onchain" />
        <Stat label="Needs your approval above" value={state ? `${fmt(state.threshold)} tUSDC` : "…"} sub="human in the loop" />
        <Stat label="Agent status" value={state ? (state.paused ? "⏸ Paused" : "● Active") : "…"}
          sub={state && <Ext href={addrUrl(state.agent)}>agent {short(state.agent)}</Ext>} />
      </section>

      <div className="grid">
        <section className="card">
          <h2>Agent console</h2>
          <form onSubmit={(e) => { e.preventDefault(); startRun(); }} className="row">
            <input value={task} onChange={(e) => setTask(e.target.value)} placeholder="Give the agent a task…" maxLength={500} />
            <button disabled={run?.status === "running"}>Run</button>
          </form>
          <div className="chips">
            {EXAMPLES.map((x) => (
              <button key={x} className="chip" disabled={run?.status === "running"} onClick={() => { setTask(x); startRun(x); }}>{x}</button>
            ))}
          </div>
          {run && (
            <div className="run">
              <div className="muted">Run #{run.id} · {run.status}</div>
              <ol className="steps">
                {run.steps.map((s, i) => (
                  <li key={i} className={s.type}>
                    <span>{ICON[s.type]}</span>
                    <span>
                      {s.text} {s.txHash && <Ext href={txUrl(s.txHash)}>tx {short(s.txHash)}</Ext>}
                    </span>
                  </li>
                ))}
                {run.status === "running" && <li className="muted"><span>…</span><span>working</span></li>}
              </ol>
              {run.answer && <div className="answer">{run.answer}</div>}
            </div>
          )}
        </section>

        <div className="col">
          <section className="card">
            <h2>Waiting for your approval {pending.length > 0 && <span className="count">{pending.length}</span>}</h2>
            {pending.length === 0 && <p className="muted">Nothing waiting. Payments above {state ? fmt(state.threshold) : "…"} tUSDC will appear here.</p>}
            {pending.map((r) => (
              <div key={r.id} className="pending">
                <div>
                  <b>{fmt(r.amount)} tUSDC</b> to {providerOf(r.to)} for <b>{r.memo}</b>
                  <div className="muted">request #{r.id} · {new Date(Number(r.createdAt) * 1000).toLocaleTimeString()}</div>
                </div>
                <div className="row">
                  <button title={ownerOnly} disabled={!isOwner || busy} onClick={() => send(`Approve #${r.id}`, walletC, "approve", [BigInt(r.id)])}>Approve</button>
                  <button title={ownerOnly} className="ghost" disabled={!isOwner || busy} onClick={() => send(`Reject #${r.id}`, walletC, "reject", [BigInt(r.id)])}>Reject</button>
                </div>
              </div>
            ))}
          </section>

          <section className="card">
            <h2>Spending policy</h2>
            {limits && (
              <form onSubmit={saveLimits} className="limits">
                <label>Per-payment cap<input value={limits.perTx} onChange={(e) => setLimits({ ...limits, perTx: e.target.value })} /></label>
                <label>Daily limit<input value={limits.daily} onChange={(e) => setLimits({ ...limits, daily: e.target.value })} /></label>
                <label>Approval above<input value={limits.threshold} onChange={(e) => setLimits({ ...limits, threshold: e.target.value })} /></label>
                <button title={ownerOnly} disabled={!isOwner || busy}>Save</button>
              </form>
            )}
            <h3>Allowed payees</h3>
            {[dep.service, dep.rogue].map((p) => {
              const ok = state?.allowlist[p.toLowerCase()];
              return (
                <div key={p} className="payee">
                  <span>{ok ? "✅" : "⛔"} {providerOf(p)} <Ext href={addrUrl(p)}>{short(p)}</Ext></span>
                  <button title={ownerOnly} className="ghost" disabled={!isOwner || busy || state == null}
                    onClick={() => send(ok ? "Remove payee" : "Allow payee", walletC, "setAllowlisted", [p, !ok])}>
                    {ok ? "Revoke" : "Allow"}
                  </button>
                </div>
              );
            })}
            <div className="row actions">
              <button title={ownerOnly} className={state?.paused ? "" : "danger"} disabled={!isOwner || busy || !state}
                onClick={() => send(state.paused ? "Resume agent" : "Pause agent", walletC, state.paused ? "unpause" : "pause")}>
                {state?.paused ? "Resume agent" : "Emergency pause"}
              </button>
              <button className="ghost" disabled={!wallet || busy} title={wallet ? "" : "Connect a wallet first"}
                onClick={() => send("Top up 50 tUSDC", tokenC, "mint", [dep.wallet, parseUnits("50", 6)])}>
                Top up 50 tUSDC
              </button>
            </div>
            {busy && <p className="muted">⏳ {busy}… confirm in your wallet</p>}
          </section>
        </div>
      </div>

      <section className="card">
        <h2>Onchain payment log</h2>
        <table>
          <thead>
            <tr><th>#</th><th>Time</th><th>Service</th><th>Paid to</th><th>Amount</th><th>How</th></tr>
          </thead>
          <tbody>
            {state?.payments.map((p, i) => ({ ...p, i })).reverse().map((p) => (
              <tr key={p.i}>
                <td>{p.i}</td>
                <td>{new Date(Number(p.timestamp) * 1000).toLocaleString()}</td>
                <td>{p.memo}</td>
                <td><Ext href={addrUrl(p.to)}>{providerOf(p.to)}</Ext></td>
                <td>{fmt(p.amount)} tUSDC</td>
                <td>{p.ownerApproved ? "👤 approved by owner" : "🤖 auto (within limits)"}</td>
              </tr>
            ))}
            {state?.requests.filter((r) => r.status === 3).length > 0 && (
              <tr><td colSpan={6} className="muted">{state.requests.filter((r) => r.status === 3).length} request(s) rejected by the owner</td></tr>
            )}
          </tbody>
        </table>
        {state?.payments.length === 0 && <p className="muted">No payments yet. Give the agent a task.</p>}
      </section>
    </div>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="stat">
      <div className="muted">{label}</div>
      <div className="value">{value}</div>
      <div className="sub muted">{sub}</div>
    </div>
  );
}
