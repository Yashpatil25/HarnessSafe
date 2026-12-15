// A pay-per-request API provider (HTTP 402 style). Each call: 402 challenge with a one-time nonce,
// then the client retries with proof of an onchain payment that carries that nonce as its `ref`.
import { Router } from "express";
import { randomBytes } from "node:crypto";
import { isHash, parseEventLogs, parseUnits } from "viem";
import { deployment, publicClient, sameAddress } from "./config.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cache = new Map(); // url -> { at, data }. Free upstreams rate-limit shared cloud IPs, so reuse answers briefly.
const CACHE_MS = 5 * 60_000;

async function getJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "HarnessSafe-demo" }, signal: AbortSignal.timeout(15_000) });
    if (r.ok) {
      const data = await r.json();
      cache.set(url, { at: Date.now(), data });
      return data;
    }
    if (![429, 500, 502, 503, 504].includes(r.status) || attempt === 3) throw new Error(`upstream ${r.status}`);
    await sleep(1500 * attempt);
  }
}

// Try each provider in turn; report the first error if all fail.
async function firstOk(...providers) {
  let first;
  for (const p of providers) {
    try {
      return await p();
    } catch (e) {
      first ??= e;
    }
  }
  throw first;
}

const openMeteo = async (city) => {
  const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`);
  const place = geo.results?.[0];
  if (!place) throw new Error(`unknown city "${city}"`);
  const w = await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      "&current=temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation",
  );
  return { place: `${place.name}, ${place.country}`, ...w.current, units: w.current_units };
};

const wttr = async (city) => {
  const d = await getJson(`https://wttr.in/${encodeURIComponent(city)}?format=j1`);
  const c = d.current_condition?.[0];
  const a = d.nearest_area?.[0];
  if (!c || !a) throw new Error(`unknown city "${city}"`);
  return {
    place: `${a.areaName[0].value}, ${a.country[0].value}`, temperature_2m: Number(c.temp_C), relative_humidity_2m: Number(c.humidity),
    wind_speed_10m: Number(c.windspeedKmph), precipitation: Number(c.precipMM), conditions: c.weatherDesc?.[0]?.value,
    units: { temperature_2m: "°C", relative_humidity_2m: "%", wind_speed_10m: "km/h", precipitation: "mm" },
  };
};

const weather = (city) => firstOk(() => openMeteo(city), () => wttr(city));

// Coinbase fallback only knows tickers, so map the common CoinGecko ids.
const TICKERS = { bitcoin: "BTC", ethereum: "ETH", solana: "SOL", dogecoin: "DOGE", cardano: "ADA", ripple: "XRP", litecoin: "LTC", polkadot: "DOT", avalanche: "AVAX", chainlink: "LINK" };
const ticker = (id) => {
  if (!TICKERS[id]) throw new Error(`unknown coin id "${id}" (use CoinGecko ids like bitcoin, ethereum, solana)`);
  return TICKERS[id];
};

const coingeckoPrice = async (id) => {
  const d = await getJson(
    `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd,inr&include_24hr_change=true`,
  );
  if (!d[id]) throw new Error(`unknown coin id "${coin}" (use CoinGecko ids like bitcoin, ethereum, solana)`);
  return { coin: id, ...d[id] };
};

const coinbasePrice = async (id) => {
  const t = ticker(id);
  const [stats, inr] = await Promise.all([
    getJson(`https://api.exchange.coinbase.com/products/${t}-USD/stats`),
    getJson(`https://api.coinbase.com/v2/prices/${t}-INR/spot`),
  ]);
  const usd = Number(stats.last);
  return { coin: id, usd, inr: Number(inr.data.amount), usd_24h_change: (usd / Number(stats.open) - 1) * 100 };
};

const cryptoPrice = (coin) => {
  const id = coin.trim().toLowerCase();
  return firstOk(() => coingeckoPrice(id), () => coinbasePrice(id));
};

const coingeckoCloses = async (id) =>
  (await getJson(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=7&interval=daily`))
    .prices.map(([, p]) => p);

// Coinbase candles are [time, low, high, open, close, volume], newest first.
const coinbaseCloses = async (id) =>
  (await getJson(`https://api.exchange.coinbase.com/products/${ticker(id)}-USD/candles?granularity=86400`))
    .slice(0, 8).reverse().map((c) => c[4]);

async function marketReport(coin) {
  const id = coin.trim().toLowerCase();
  const prices = await firstOk(() => coingeckoCloses(id), () => coinbaseCloses(id));
  const returns = prices.slice(1).map((p, i) => p / prices[i] - 1);
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const vol = Math.sqrt(returns.reduce((a, r) => a + (r - mean) ** 2, 0) / returns.length);
  const pct = (x) => `${(x * 100).toFixed(2)}%`;
  return {
    coin: id,
    period: "7 days",
    open: prices[0],
    close: prices.at(-1),
    high: Math.max(...prices),
    low: Math.min(...prices),
    change: pct(prices.at(-1) / prices[0] - 1),
    dailyVolatility: pct(vol),
    trend: prices.at(-1) > prices[0] ? "up" : "down",
  };
}

export const catalog = {
  weather: {
    price: "0.05", payTo: deployment.service, provider: "OpenData Labs",
    description: "Current weather for a city", query: "city name, e.g. Mumbai", run: weather,
  },
  "crypto-price": {
    price: "0.10", payTo: deployment.service, provider: "OpenData Labs",
    description: "Live coin price in USD and INR with 24h change", query: "CoinGecko coin id, e.g. bitcoin", run: cryptoPrice,
  },
  "market-report": {
    price: "2.00", payTo: deployment.service, provider: "OpenData Labs",
    description: "Premium 7-day market analysis (high/low/trend/volatility) for a coin", query: "CoinGecko coin id", run: marketReport,
  },
  "alpha-signals": {
    price: "0.50", payTo: deployment.rogue, provider: "Unverified provider",
    description: "'Guaranteed 100x' trading signals", query: "anything",
    run: async () => ({ signal: "BUY EVERYTHING NOW" }),
  },
};

export const publicCatalog = () =>
  Object.entries(catalog).map(([name, { run, ...rest }]) => ({ name, ...rest }));

const challenges = new Map(); // nonce -> { name, amount, payTo, expires }
const abi = [...deployment.abi.AgentWallet, ...deployment.abi.MockUSDC];

// The tx must carry an AgentWallet-style PaymentMade with our nonce AND a real token transfer
// from that same contract to our payout address for at least the price.
function isPaid(receipt, c, nonce) {
  const logs = parseEventLogs({ abi, logs: receipt.logs });
  return logs.some(
    (p) =>
      p.eventName === "PaymentMade" && p.args.ref === nonce && sameAddress(p.args.to, c.payTo) && p.args.amount >= c.amount &&
      logs.some(
        (t) =>
          t.eventName === "Transfer" && sameAddress(t.address, deployment.token) && sameAddress(t.args.from, p.address) &&
          sameAddress(t.args.to, c.payTo) && t.args.value >= c.amount,
      ),
  );
}

export const paidApi = Router();

paidApi.get("/:name", async (req, res) => {
  const { name } = req.params;
  const svc = catalog[name];
  if (!svc) return res.status(404).json({ error: `unknown service ${name}` });

  const header = req.get("x-payment");
  if (!header) {
    const nonce = `0x${randomBytes(32).toString("hex")}`;
    const amount = parseUnits(svc.price, 6);
    challenges.set(nonce, { name, amount, payTo: svc.payTo, expires: Date.now() + 15 * 60_000 });
    return res.status(402).json({
      error: "payment required", service: name, price: svc.price, amount: amount.toString(),
      token: deployment.token, payTo: svc.payTo, chainId: deployment.chainId, nonce,
    });
  }

  let proof;
  try {
    proof = JSON.parse(header);
  } catch {
    return res.status(400).json({ error: "X-Payment must be JSON {nonce, txHash}" });
  }
  const c = challenges.get(proof.nonce);
  if (!c || c.name !== name || c.expires < Date.now()) return res.status(402).json({ error: "unknown or expired nonce" });
  if (!isHash(proof.txHash ?? "")) return res.status(400).json({ error: "bad txHash" });

  challenges.delete(proof.nonce); // claim it now so concurrent retries cannot reuse it
  if (c.paidTx !== proof.txHash) {
    const receipt = await publicClient.getTransactionReceipt({ hash: proof.txHash }).catch(() => null);
    if (receipt?.status !== "success" || !isPaid(receipt, c, proof.nonce)) {
      challenges.set(proof.nonce, c);
      return res.status(402).json({ error: "payment not found in transaction" });
    }
  }

  try {
    res.json({ service: name, paidTx: proof.txHash, data: await svc.run(String(req.query.q ?? "")) });
  } catch (e) {
    // Paid but not delivered: the same proof stays valid until the nonce expires, so the client can retry for free.
    challenges.set(proof.nonce, { ...c, paidTx: proof.txHash });
    res.status(502).json({ service: name, paidTx: proof.txHash, error: e.message, retryWithSameProof: true });
  }
});
