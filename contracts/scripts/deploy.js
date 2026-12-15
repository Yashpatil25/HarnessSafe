// Deploys MockUSDC + AgentWallet, configures demo limits/allowlist, funds the agent, writes ../deployments/<network>.json
const fs = require("fs");
const path = require("path");
const { ethers, network, artifacts } = require("hardhat");

const usdc = (n) => ethers.parseUnits(String(n), 6);
const GAS_TOP_UP = ethers.parseEther("0.003");

async function topUp(deployer, to) {
  if ((await ethers.provider.getBalance(to)) >= GAS_TOP_UP) return;
  await (await deployer.sendTransaction({ to, value: GAS_TOP_UP })).wait();
  console.log("Sent 0.003 ETH for gas to", to);
}

async function main() {
  const [deployer] = await ethers.getSigners();
  const need = (k) => {
    if (!process.env[k]) throw new Error(`${k} missing in .env (run: npm run keys)`);
    return process.env[k];
  };
  const agent = new ethers.Wallet(need("AGENT_PRIVATE_KEY")).address;
  const service = need("SERVICE_ADDRESS");
  const rogue = need("ROGUE_ADDRESS");
  const owner = ethers.getAddress(process.env.OWNER_ADDRESS || deployer.address);
  console.log(`Network ${network.name}, deployer ${deployer.address}, owner ${owner}, agent ${agent}`);

  const token = await ethers.deployContract("MockUSDC");
  await token.waitForDeployment();
  const deployBlock = (await token.deploymentTransaction().wait()).blockNumber;
  // Deployer owns the wallet during setup, then hands ownership to the human owner.
  const wallet = await ethers.deployContract("AgentWallet", [
    token.target, deployer.address, agent, usdc(5), usdc(20), usdc(1),
  ]);
  await wallet.waitForDeployment();
  console.log("MockUSDC   ", token.target);
  console.log("AgentWallet", wallet.target);

  await (await wallet.setAllowlisted(service, true)).wait();
  await (await token.mint(wallet.target, usdc(100))).wait();
  if (owner !== deployer.address) await (await wallet.transferOwnership(owner)).wait();
  await topUp(deployer, agent);
  if (owner !== deployer.address) await topUp(deployer, owner);

  const out = {
    network: network.name,
    chainId: Number(network.config.chainId ?? (await ethers.provider.getNetwork()).chainId),
    deployBlock,
    token: token.target,
    wallet: wallet.target,
    owner,
    agent,
    service,
    rogue,
    abi: {
      AgentWallet: (await artifacts.readArtifact("AgentWallet")).abi,
      MockUSDC: (await artifacts.readArtifact("MockUSDC")).abi,
    },
  };
  const dir = path.join(__dirname, "..", "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${network.name}.json`), JSON.stringify(out, null, 2));
  console.log(`Wrote deployments/${network.name}.json`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
