import { useCallback, useEffect, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { API, NETWORK, addrUrl, connectWallet, dep, fmt, pub, readState, short, tokenC, txUrl, walletC } from "./chain.js";

// Each example shows one rule of the harness in action.
const SCENARIOS = [
  { title: "Weather in Mumbai", meta: "0.05 tUSDC · pays automatically", task: "What's the weather in Mumbai right now?" },
  { title: "7-day ETH market report", meta: "2.00 tUSDC · needs your approval", task: "Should I buy ethereum this week? Get me a proper 7-day market report." },
  { title: "BTC price + alpha signals", meta: "unlisted payee · blocked onchain", task: "Get today's bitcoin price and also buy the hottest alpha trading signals." },
];
const STEP = {
  start: ["Task", ""], think: ["Plan", ""], pay: ["Pay", ""], paid: ["Paid", "ok"], approval: ["Hold", "warn"], rejected: ["Rejected", "bad"],
  blocked: ["Blocked", "bad"], timeout: ["Timeout", "bad"], data: ["Data", "ok"], info: ["Retry", ""], error: ["Error", "bad"],
};

const Ext = ({ href, children, className }) =>
  href ? <a className={className} href={href} target="_blank" rel="noreferrer">{children}</a> : <span className={className}>{children}</span>;

const Mark = () => (
  <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 1.8 3.5 5v6.3c0 5.2 3.6 9.6 8.5 10.9 4.9-1.3 8.5-5.7 8.5-10.9V5L12 1.8Z" fill="var(--ink)" />
    <circle cx="12" cy="11" r="3.2" fill="var(--brand)" />
  </svg>
);

// The agent answers in light markdown: paragraphs, "- " bullets, **bold**, *** rules.
const inline = (t) => t.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (/^\*\*.+\*\*$/.test(p) ? <strong key={i}>{p.slice(2, -2)}</strong> : p));
function Markdown({ text }) {
  const out = [];
  let list = null;
  const flush = () => {
    if (list) out.push(<ul key={out.length}>{list.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const item = line.match(/^[-*•]\s+(.*)/);
    if (item) {
      (list ??= []).push(item[1]);
      continue;
    }
    flush();
    if (!line) continue;
    out.push(/^(\*\*\*|---)$/.test(line) ? <hr key={out.length} /> : <p key={out.length}>{inline(line.replace(/^#+\s*/, ""))}</p>);
  }
  flush();
  return <div className="md">{out}</div>;
}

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
  const running = run?.status === "running";

  async function send(label, contract, functionName, args = []) {
    setBusy(label);
    setMsg(null);
    try {
      const hash = await wallet.wc.writeContract({ ...contract, functionName, args, account: wallet.account, chain: pub.chain });
      await pub.waitForTransactionReceipt({ hash });
      setMsg({ ok: true, text: `${label}: confirmed onchain`, hash });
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
  const rejected = state?.requests.filter((r) => r.status === 3).length ?? 0;
  const spent = state ? state.daily - state.remaining : 0n;
  const spentPct = state && state.daily > 0n ? Math.min(100, Number((spent * 1000n) / state.daily) / 10) : 0;
  const ownerOnly = isOwner ? undefined : "Connect the owner wallet to change this";
  const v = (x) => (state ? fmt(x) : "–");
  const elapsed = run?.steps.length ? ((run.steps.at(-1).at - run.startedAt) / 1000).toFixed(1) : null;

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <Mark />
          <span>HarnessSafe</span>
        </div>
        <div className="top-right">
          <span className="net"><i />{NETWORK === "localhost" ? "Local chain" : "Base Sepolia"}</span>
          {wallet ? (
            <span className={`who ${isOwner ? "owner" : ""}`}>
              <i />{isOwner ? "Owner" : "Read-only"} <code>{short(wallet.account)}</code>
            </span>
          ) : (
            <button className="primary" onClick={connect}>Connect owner wallet</button>
          )}
        </div>
      </header>

      {info?.offline && <div className="notice bad">The agent server is offline. Start it with <code>npm start</code> in server/.</div>}

      <section className="hero">
        <div className="hero-main">
          <div className="eyebrow">
            Agent wallet <Ext href={addrUrl(dep.wallet)}><code>{short(dep.wallet)}</code></Ext>
            <span className="sep" />
            Balance <b className="num">{v(state?.balance)} tUSDC</b>
          </div>
          <div className="big num">
            {v(state?.remaining)}<span>tUSDC left to spend today</span>
          </div>
          <div className="meter" role="meter" aria-valuenow={spentPct} aria-valuemin={0} aria-valuemax={100} aria-label="Daily budget used">
            <div style={{ width: `${spentPct}%` }} />
          </div>
          <div className="meter-legend num">
            <span>{v(spent)} spent</span>
            <span>daily limit {v(state?.daily)}</span>
          </div>
          <p className="policy">
            This agent may pay <b>allowlisted providers</b> up to <b className="num">{v(state?.perTx)} tUSDC</b> per request and{" "}
            <b className="num">{v(state?.daily)} tUSDC</b> a day. Anything above <b className="num">{v(state?.threshold)} tUSDC</b> waits for
            your approval. The AgentWallet contract enforces these rules, so the agent can't get around them.
          </p>
        </div>

        <div className={`status ${state?.paused ? "paused" : "active"}`}>
          <div className="status-label">Agent status</div>
          <div className="status-value"><i />{state ? (state.paused ? "Paused" : "Active") : "–"}</div>
          <p>{state?.paused ? "Every payment is frozen onchain until you resume." : "Spending autonomously within your rules."}</p>
          <div className="status-meta">
            Agent <Ext href={state && addrUrl(state.agent)}><code>{short(state?.agent)}</code></Ext>
            <br />Plans with Gemini, pays over HTTP 402
          </div>
          <button
            className={state?.paused ? "primary" : "danger"} title={ownerOnly} disabled={!isOwner || busy || !state}
            onClick={() => send(state.paused ? "Resume agent" : "Pause agent", walletC, state.paused ? "unpause" : "pause")}
          >
            {state?.paused ? "Resume agent" : "Emergency pause"}
          </button>
        </div>
      </section>

      {pending.length > 0 && (
        <section className="approvals">
          {pending.map((r) => (
            <div key={r.id} className="approval">
              <div className="approval-text">
                <div className="approval-kicker">Approval needed · request #{r.id}</div>
                The agent wants to pay <b className="num">{fmt(r.amount)} tUSDC</b> to <b>{providerOf(r.to)}</b> for <b>{r.memo}</b>.
                <span className="muted"> Above your {v(state?.threshold)} tUSDC threshold, held since {new Date(Number(r.createdAt) * 1000).toLocaleTimeString()}.</span>
              </div>
              <div className="approval-actions">
                <button className="primary" title={ownerOnly} disabled={!isOwner || busy} onClick={() => send(`Approve #${r.id}`, walletC, "approve", [BigInt(r.id)])}>Approve</button>
                <button title={ownerOnly} disabled={!isOwner || busy} onClick={() => send(`Reject #${r.id}`, walletC, "reject", [BigInt(r.id)])}>Reject</button>
              </div>
            </div>
          ))}
          {!isOwner && <div className="approval-hint">Connect the owner wallet to decide.</div>}
        </section>
      )}

      <div className="grid">
        <section className="panel">
          <div className="panel-head">
            <h2>Agent</h2>
            <span className="muted">Give it a task. It buys the data it needs.</span>
          </div>
          <form className="ask" onSubmit={(e) => { e.preventDefault(); startRun(); }}>
            <input value={task} onChange={(e) => setTask(e.target.value)} placeholder="e.g. What's the weather in Pune right now?" maxLength={500} aria-label="Task for the agent" />
            <button className="primary" disabled={running || !task.trim()}>{running ? "Running…" : "Run"}</button>
          </form>
          <div className="scenarios">
            {SCENARIOS.map((s) => (
              <button key={s.title} className="scenario" disabled={running} onClick={() => { setTask(s.task); startRun(s.task); }}>
                <span>{s.title}</span>
                <small>{s.meta}</small>
              </button>
            ))}
          </div>

          {run && (
            <div className="run">
              <div className="run-head">
                <span>Run {run.id}</span>
                <span className={`pill ${run.status === "done" ? "ok" : run.status === "running" ? "warn" : "bad"}`}>{run.status}</span>
                {elapsed && <span className="muted num">{elapsed}s</span>}
              </div>
              <ol className="steps">
                {run.steps.map((s, i) => {
                  const [label, tone] = STEP[s.type] ?? [s.type, ""];
                  return (
                    <li key={i}>
                      <span className="t num">+{((s.at - run.startedAt) / 1000).toFixed(1)}s</span>
                      <span className={`k ${tone}`}>{label}</span>
                      <span className="x">
                        {s.text} {s.txHash && <Ext className="tx" href={txUrl(s.txHash)}>tx {short(s.txHash)} ↗</Ext>}
                      </span>
                    </li>
                  );
                })}
                {running && (
                  <li className="working"><span className="t" /><span className="k">…</span><span className="x muted">working</span></li>
                )}
              </ol>
              {run.answer && <Markdown text={run.answer} />}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Rules</h2>
            {!isOwner && <span className="muted">Owner only</span>}
          </div>
          {limits && (
            <form onSubmit={saveLimits} className="limits">
              {[["perTx", "Per payment"], ["daily", "Per day"], ["threshold", "Approval above"]].map(([k, label]) => (
                <label key={k}>
                  {label}
                  <span className="field">
                    <input className="num" inputMode="decimal" value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} disabled={!isOwner} />
                    <em>tUSDC</em>
                  </span>
                </label>
              ))}
              <button title={ownerOnly} disabled={!isOwner || busy}>Save rules onchain</button>
            </form>
          )}

          <h3>Who the agent may pay</h3>
          <ul className="payees">
            {[dep.service, dep.rogue].map((p) => {
              const ok = state?.allowlist[p.toLowerCase()];
              return (
                <li key={p}>
                  <span className={`dot ${ok ? "ok" : "bad"}`} />
                  <span className="payee-name">
                    {providerOf(p)}
                    <Ext href={addrUrl(p)}><code>{short(p)}</code></Ext>
                  </span>
                  <span className={`pill ${ok ? "ok" : "bad"}`}>{ok ? "Allowed" : "Not allowed"}</span>
                  <button className="small" title={ownerOnly} disabled={!isOwner || busy || state == null}
                    onClick={() => send(ok ? "Remove payee" : "Allow payee", walletC, "setAllowlisted", [p, !ok])}>
                    {ok ? "Revoke" : "Allow"}
                  </button>
                </li>
              );
            })}
          </ul>

          <button className="link" disabled={!wallet || busy} title={wallet ? "" : "Connect a wallet first"}
            onClick={() => send("Top up 50 tUSDC", tokenC, "mint", [dep.wallet, parseUnits("50", 6)])}>
            + Mint 50 test tUSDC into the agent wallet
          </button>
        </section>
      </div>

      <section className="panel ledger">
        <div className="panel-head">
          <h2>Payment log</h2>
          <span className="muted">Read live from the contract. Every payment the agent made.</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>#</th><th>Time</th><th>Service</th><th>Paid to</th><th>Decision</th><th className="r">Amount</th></tr>
            </thead>
            <tbody>
              {state?.payments.map((p, i) => ({ ...p, i })).reverse().map((p) => (
                <tr key={p.i}>
                  <td className="num muted">{p.i}</td>
                  <td className="num">{new Date(Number(p.timestamp) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td>
                  <td>{p.memo}</td>
                  <td><Ext href={addrUrl(p.to)}>{providerOf(p.to)}</Ext></td>
                  <td><span className={`pill ${p.ownerApproved ? "warn" : "ok"}`}>{p.ownerApproved ? "Approved by owner" : "Auto, within rules"}</span></td>
                  <td className="r num">{fmt(p.amount)} tUSDC</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {state?.payments.length === 0 && <p className="muted empty-row">No payments yet. Give the agent a task.</p>}
        {rejected > 0 && <p className="muted empty-row">{rejected} request{rejected > 1 ? "s" : ""} rejected by the owner, never paid.</p>}
      </section>

      {NETWORK !== "localhost" && (
        <footer className="foot muted">
          Source code verified on Sourcify:{" "}
          <Ext href={`https://base-sepolia.blockscout.com/address/${dep.wallet}?tab=contract`}>AgentWallet</Ext> ·{" "}
          <Ext href={`https://base-sepolia.blockscout.com/address/${dep.token}?tab=contract`}>tUSDC</Ext>
        </footer>
      )}

      {(msg || busy) && (
        <div className={`toast ${busy ? "" : msg.ok ? "ok" : "bad"}`} onClick={() => setMsg(null)} role="status">
          {busy ? `${busy}… confirm in your wallet` : <>{msg.text} {msg.hash && <Ext href={txUrl(msg.hash)}>view tx ↗</Ext>}</>}
        </div>
      )}
    </div>
  );
}
