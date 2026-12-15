// Creates ../.env with fresh testnet keys. Never overwrites a value that is already set.
const fs = require("fs");
const path = require("path");
const { Wallet } = require("ethers");

const envPath = path.join(__dirname, "..", "..", ".env");
const examplePath = path.join(__dirname, "..", "..", ".env.example");
let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : fs.readFileSync(examplePath, "utf8");

const fill = (name, value) => {
  const re = new RegExp(`^${name}=\\s*$`, "m");
  if (re.test(env)) env = env.replace(re, `${name}=${value}`);
};

const deployer = Wallet.createRandom();
fill("DEPLOYER_PRIVATE_KEY", deployer.privateKey);
fill("AGENT_PRIVATE_KEY", Wallet.createRandom().privateKey);
fill("SERVICE_ADDRESS", Wallet.createRandom().address);
fill("ROGUE_ADDRESS", Wallet.createRandom().address);
fs.writeFileSync(envPath, env);

require("dotenv").config({ path: envPath, override: true, quiet: true });
console.log("Wrote", envPath);
console.log("Fund this deployer address with Base Sepolia ETH from a faucet:");
console.log("  ", new Wallet(process.env.DEPLOYER_PRIVATE_KEY).address);
