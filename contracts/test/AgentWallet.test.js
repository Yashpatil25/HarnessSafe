const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const usdc = (n) => ethers.parseUnits(String(n), 6);
const ref = (s) => ethers.id(s);

describe("AgentWallet", () => {
  let token, wallet, owner, agent, service, rogue, stranger;

  beforeEach(async () => {
    [owner, agent, service, rogue, stranger] = await ethers.getSigners();
    token = await ethers.deployContract("MockUSDC");
    wallet = await ethers.deployContract("AgentWallet", [
      token.target, owner.address, agent.address, usdc(5), usdc(10), usdc(1),
    ]);
    await token.mint(wallet.target, usdc(100));
    await wallet.setAllowlisted(service.address, true);
  });

  it("pays an allowlisted service under the threshold immediately and logs it", async () => {
    await expect(wallet.connect(agent).pay(service.address, usdc(0.5), ref("a"), "weather"))
      .to.emit(wallet, "PaymentMade").withArgs(0, service.address, usdc(0.5), ref("a"), "weather", false);
    expect(await token.balanceOf(service.address)).to.equal(usdc(0.5));
    expect(await wallet.spentToday()).to.equal(usdc(0.5));
    const [p] = await wallet.getPayments();
    expect(p.memo).to.equal("weather");
  });

  it("blocks payees that are not allowlisted", async () => {
    await expect(wallet.connect(agent).pay(rogue.address, usdc(0.1), ref("a"), ""))
      .to.be.revertedWithCustomError(wallet, "NotAllowlisted").withArgs(rogue.address);
  });

  it("only the agent can pay; only the owner can configure", async () => {
    await expect(wallet.connect(stranger).pay(service.address, 1, ref("a"), ""))
      .to.be.revertedWithCustomError(wallet, "NotAgent");
    await expect(wallet.connect(agent).setLimits(1, 1, 1))
      .to.be.revertedWithCustomError(wallet, "OwnableUnauthorizedAccount");
    await expect(wallet.connect(agent).setAllowlisted(rogue.address, true))
      .to.be.revertedWithCustomError(wallet, "OwnableUnauthorizedAccount");
    await expect(wallet.connect(agent).withdraw(agent.address, 1))
      .to.be.revertedWithCustomError(wallet, "OwnableUnauthorizedAccount");
  });

  it("rejects zero amounts, amounts over the per-tx limit and reused refs", async () => {
    await expect(wallet.connect(agent).pay(service.address, 0, ref("a"), ""))
      .to.be.revertedWithCustomError(wallet, "ZeroAmount");
    await expect(wallet.connect(agent).pay(service.address, usdc(6), ref("a"), ""))
      .to.be.revertedWithCustomError(wallet, "OverPerTxLimit");
    await wallet.connect(agent).pay(service.address, usdc(1), ref("a"), "");
    await expect(wallet.connect(agent).pay(service.address, usdc(1), ref("a"), ""))
      .to.be.revertedWithCustomError(wallet, "RefAlreadyUsed");
  });

  it("enforces the daily limit and resets it the next day", async () => {
    for (let i = 0; i < 10; i++) await wallet.connect(agent).pay(service.address, usdc(1), ref("d" + i), "");
    expect(await wallet.remainingToday()).to.equal(0);
    await expect(wallet.connect(agent).pay(service.address, usdc(1), ref("over"), ""))
      .to.be.revertedWithCustomError(wallet, "OverDailyLimit").withArgs(usdc(1), 0);
    await time.increase(24 * 60 * 60);
    expect(await wallet.remainingToday()).to.equal(usdc(10));
    await wallet.connect(agent).pay(service.address, usdc(1), ref("next"), "");
    expect(await wallet.spentToday()).to.equal(usdc(1));
  });

  it("queues payments above the threshold until the owner approves", async () => {
    await expect(wallet.connect(agent).pay(service.address, usdc(3), ref("big"), "report"))
      .to.emit(wallet, "ApprovalRequested").withArgs(0, service.address, usdc(3), ref("big"), "report");
    expect(await token.balanceOf(service.address)).to.equal(0);
    expect((await wallet.getRequest(0)).status).to.equal(1); // Pending

    await expect(wallet.connect(agent).approve(0)).to.be.revertedWithCustomError(wallet, "OwnableUnauthorizedAccount");
    await expect(wallet.approve(0))
      .to.emit(wallet, "PaymentMade").withArgs(0, service.address, usdc(3), ref("big"), "report", true);
    expect(await token.balanceOf(service.address)).to.equal(usdc(3));
    expect((await wallet.getRequest(0)).status).to.equal(2); // Executed
    await expect(wallet.approve(0)).to.be.revertedWithCustomError(wallet, "NotPending");
  });

  it("owner can reject a request, and approval fails if the payee was revoked", async () => {
    await wallet.connect(agent).pay(service.address, usdc(2), ref("r1"), "");
    await wallet.connect(agent).pay(service.address, usdc(2), ref("r2"), "");
    await expect(wallet.reject(0)).to.emit(wallet, "RequestRejected").withArgs(0);
    expect((await wallet.getRequest(0)).status).to.equal(3); // Rejected
    await wallet.setAllowlisted(service.address, false);
    await expect(wallet.approve(1)).to.be.revertedWithCustomError(wallet, "NotAllowlisted");
    await expect(wallet.approve(99)).to.be.revertedWithCustomError(wallet, "NotPending");
  });

  it("pause stops the agent; owner can withdraw", async () => {
    await wallet.pause();
    await expect(wallet.connect(agent).pay(service.address, 1, ref("p"), ""))
      .to.be.revertedWithCustomError(wallet, "EnforcedPause");
    await wallet.unpause();
    await wallet.withdraw(owner.address, usdc(40));
    expect(await token.balanceOf(owner.address)).to.equal(usdc(40));
  });

  it("validates limits", async () => {
    await expect(wallet.setLimits(usdc(1), usdc(10), usdc(2))).to.be.revertedWithCustomError(wallet, "InvalidLimits");
    await expect(wallet.setLimits(0, usdc(10), 0)).to.be.revertedWithCustomError(wallet, "InvalidLimits");
    await expect(wallet.setLimits(usdc(2), usdc(4), usdc(1)))
      .to.emit(wallet, "LimitsUpdated").withArgs(usdc(2), usdc(4), usdc(1));
  });
});
