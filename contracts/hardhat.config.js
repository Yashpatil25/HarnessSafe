const path = require("path");
// Keep Hardhat's compiler downloads inside the project instead of C:\Users\...\AppData (C: is nearly full).
process.env.LOCALAPPDATA = path.join(__dirname, ".hardhat-cache");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
require("@nomicfoundation/hardhat-toolbox");

const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.28",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks: {
    baseSepolia: {
      url: process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org",
      chainId: 84532,
      accounts: deployerKey ? [deployerKey] : [],
    },
  },
  etherscan: {
    apiKey: process.env.ETHERSCAN_API_KEY || "",
  },
  sourcify: { enabled: true },
};
