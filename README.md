# Quai Relay

Get QUAI out of a wallet that can **call a contract** but cannot make a **plain transfer**.

Some in-app wallets refuse an ordinary send (on Quai it often surfaces as `could not coalesce
error`) while happily signing contract interactions. QUAI held in such a wallet is stuck. This
repository is the way out: a tiny on-chain relay and a static page that calls it.

```
your wallet ──sendTo(recipient) + value──▶ QuaiRelay ──same transaction──▶ recipient
```

## The contract

[`contracts/QuaiRelay.sol`](contracts/QuaiRelay.sol) — one function:

```solidity
function sendTo(address payable to) external payable;
```

It forwards exactly `msg.value` to `to` and reverts the whole transaction if the recipient cannot
be paid. There is nothing to trust, by construction:

- **Stateless.** No owner, no admin, no fee, no setter, no upgrade, no `selfdestruct`, no storage.
- **Never holds funds.** There is deliberately no `receive()`: a plain transfer *to the relay* is
  rejected rather than stranded, because a contract with no withdraw must never be able to
  accumulate a balance.
- **Refuses the recipients that lose money:** the zero address, itself, and any address outside
  Cyprus-1 (first byte `0x00`) — QUAI sent across zones this way is unreachable — and any Qi-ledger
  address (second byte `0x80` or above), which on Quai would otherwise burn the whole gas limit.

| Network | Address |
|---|---|
| Quai mainnet, Cyprus-1 (chain 9) — **v2, use this** | [`0x003D2EC4C1Ff5e98898fEa6C6D1AAaA48FaDc11A`](https://quaiscan.io/address/0x003D2EC4C1Ff5e98898fEa6C6D1AAaA48FaDc11A) |
| Retired v1 (2026-09-19, no Qi check — do not use for new sends) | [`0x0031B09e63592B713768761cdDACC603974c10bD`](https://quaiscan.io/address/0x0031B09e63592B713768761cdDACC603974c10bD) |

Deploy transaction, compiler and runtime size are in [`deployments.json`](deployments.json).

## The page

`index.html` + `app.js` + `relay-core.js`. No build step, no dependencies, no analytics, no
cookies or storage, and a Content-Security-Policy that allows exactly one network destination: the
public Quai RPC. Open it inside the wallet's in-app browser, connect, paste the destination, send.

It **never asks for a seed phrase or a private key** and has no field that could take one. Signing
happens inside your wallet. Anything that asks you for a seed phrase is not this tool.

What it guards, because these are the two ways to lose money here:

1. **The destination.** Non-Cyprus-1 addresses are refused, not warned about. A mixed-case address
   whose EIP-55 checksum does not match is refused too — that is a typo.
2. **"Send everything".** The relay call's own gas is kept back with 25% headroom; if the balance
   cannot cover its own fee the page refuses rather than sending a transaction that must fail.

Quai's RPC rejects un-checksummed addresses outright, and wallets return lowercase ones, so the
page checksums every address itself (a self-contained keccak-256, verified against published
vectors in the tests — a page that moves money should not pull code from a CDN).

## Run it

Any static host works, including IPFS. Locally:

```bash
npx serve .
```

## Test

```bash
npm test
```

Covers keccak vectors, the selector (derived from the signature, not hand-typed), checksums
against addresses the chain accepted, destination rules, the send-everything maths, calldata
encoding, and a fence asserting the shipped files contain no remote scripts, trackers, storage
access, secret inputs or key-shaped material. The Solidity tests (`test/QuaiRelay.test.cjs`) run
under Hardhat and additionally prove statelessness: one function, zero storage slots written,
plain transfers rejected, a refusing recipient reverts the call with the sender's QUAI intact.

## What this cannot do

Protect you from naming the wrong recipient. A transfer cannot be undone. Check the address.

MIT licensed. No warranty — read [`SECURITY.md`](SECURITY.md).
