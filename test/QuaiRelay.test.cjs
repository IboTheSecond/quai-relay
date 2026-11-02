const { expect } = require('chai');
const { ethers } = require('hardhat');

// QuaiRelay turns a transfer into a contract call, for wallets that can do the second but not the
// first. The properties that matter: it is stateless, it can never hold a balance, and the value
// goes to exactly the address the caller named.

const eth = (n) => ethers.parseEther(String(n));
const cyprus1 = (addr) => ethers.getAddress(('0x00' + addr.slice(4)).toLowerCase());

describe('QuaiRelay', () => {
  async function deploy() {
    const [deployer, alice, bob] = await ethers.getSigners();
    const Relay = await ethers.getContractFactory('QuaiRelay');
    const relay = await Relay.deploy();
    await relay.waitForDeployment();
    return { relay, deployer, alice, bob };
  }

  it('hands the exact value to the named recipient in the same transaction, and keeps nothing', async () => {
    const { relay, alice, bob } = await deploy();
    const to = cyprus1(bob.address);
    const before = await ethers.provider.getBalance(to);
    await expect(relay.connect(alice).sendTo(to, { value: eth(7) }))
      .to.emit(relay, 'Relayed').withArgs(alice.address, to, eth(7));
    expect(await ethers.provider.getBalance(to)).to.equal(before + eth(7));
    expect(await ethers.provider.getBalance(await relay.getAddress())).to.equal(0n);
  });

  it('two callers naming different recipients never affect each other (nothing is remembered)', async () => {
    const { relay, alice, bob } = await deploy();
    const a = cyprus1('0x' + '11'.repeat(20));
    const b = cyprus1('0x' + '22'.repeat(20));
    await relay.connect(alice).sendTo(a, { value: eth(1) });
    await relay.connect(bob).sendTo(b, { value: eth(2) });
    await relay.connect(alice).sendTo(a, { value: eth(3) });
    expect(await ethers.provider.getBalance(a)).to.equal(eth(4));
    expect(await ethers.provider.getBalance(b)).to.equal(eth(2));
  });

  it('is stateless and has exactly one way in: no storage, no owner, no receive, no second writer', async () => {
    const { relay, alice } = await deploy();
    const writers = relay.interface.fragments
      .filter((f) => f.type === 'function' && !['view', 'pure'].includes(f.stateMutability)).map((f) => f.name);
    expect(writers).to.deep.equal(['sendTo']);
    expect(relay.interface.fragments.filter((f) => f.type === 'function').length).to.equal(1); // not even a getter
    expect(relay.interface.fragments.some((f) => f.type === 'receive' || f.type === 'fallback')).to.equal(false);
    // No storage was ever written.
    for (let slot = 0; slot < 4; slot += 1) {
      expect(await ethers.provider.getStorage(await relay.getAddress(), slot)).to.equal(ethers.ZeroHash);
    }
    // A plain transfer is REJECTED, not stranded: a contract with no withdraw must never hold QUAI.
    await expect(alice.sendTransaction({ to: await relay.getAddress(), value: eth(1) })).to.be.reverted;
    expect(await ethers.provider.getBalance(await relay.getAddress())).to.equal(0n);
  });

  it('refuses the recipients that would lose the money', async () => {
    const { relay, alice } = await deploy();
    await expect(relay.connect(alice).sendTo(ethers.ZeroAddress, { value: eth(1) })).to.be.revertedWith('Zero recipient');
    await expect(relay.connect(alice).sendTo(await relay.getAddress(), { value: eth(1) })).to.be.reverted; // itself
    const otherZone = ethers.getAddress('0x01' + 'ab'.repeat(19));
    await expect(relay.connect(alice).sendTo(otherZone, { value: eth(1) })).to.be.revertedWith('Recipient not Cyprus-1');
    await expect(relay.connect(alice).sendTo(cyprus1(alice.address), { value: 0 })).to.be.revertedWith('Zero amount');
  });

  it('refuses a Qi-ledger recipient by name, at both edges of the ledger bit', async () => {
    const { relay, alice } = await deploy();
    // On Quai mainnet a value call to a Qi address burns the whole gas limit (measured 2026-11-02).
    // v2 refuses it up front so estimateGas fails with a reason instead of an out-of-gas.
    for (const qi of ['0x0080' + '00'.repeat(18), '0x00ff' + 'ff'.repeat(18)]) {
      await expect(relay.connect(alice).sendTo(ethers.getAddress(qi), { value: eth(1) }))
        .to.be.revertedWith('Recipient is a Qi address');
    }
    // The highest Quai-ledger address still goes through.
    const lastQuai = ethers.getAddress('0x007f' + 'ff'.repeat(18));
    await relay.connect(alice).sendTo(lastQuai, { value: eth(1) });
    expect(await ethers.provider.getBalance(lastQuai)).to.equal(eth(1));
  });

  it('a recipient that refuses payment reverts the whole call — the sender keeps their QUAI', async () => {
    const { relay, alice } = await deploy();
    // The relay itself has no receive(), so a second relay is a convenient "refuses QUAI" target —
    // but it must be Cyprus-1 shaped to get past the zone check, so use setCode at such an address.
    const refuser = cyprus1('0x' + '33'.repeat(20));
    const code = await ethers.provider.getCode(await relay.getAddress());
    await ethers.provider.send('hardhat_setCode', [refuser, code]);
    const before = await ethers.provider.getBalance(alice.address);
    await expect(relay.connect(alice).sendTo(refuser, { value: eth(5) })).to.be.revertedWith('Payout failed');
    expect(await ethers.provider.getBalance(refuser)).to.equal(0n);
    expect(before - (await ethers.provider.getBalance(alice.address))).to.be.lt(eth(1)); // only gas left her wallet
  });
});
