# Security

## What you are trusting

- **The contract:** nothing. It has no owner and no state; read its ~30 lines.
- **The page:** that the three files you loaded (`index.html`, `app.js`, `relay-core.js`) are the
  ones in this repository. Serve them yourself, or from IPFS where the content hash *is* the
  guarantee, if you would rather not trust someone else's host.
- **Your wallet:** it shows you the transaction before you approve it. The `to` should be the relay
  address in the README; the recipient is inside the call data.

## This tool will never

- ask for a seed phrase, private key, password or "wallet validation";
- ask you to approve a token allowance (it only moves native QUAI);
- send anything anywhere except the one RPC host named in its Content-Security-Policy.

If a page claiming to be this tool does any of those, it is a phishing copy.

## Reporting a problem

Open an issue. For anything that could cost users money, describe the impact without a working
exploit and ask for a private channel first.

## Known limits

- The page trusts the public RPC for the balance and gas price it *displays*; a lying RPC could
  make "send everything" over- or under-estimate the fee. It cannot change the recipient or the
  amount you approve in your wallet.
- A recipient that is a contract without a payable fallback will cause `sendTo` to revert. Your
  QUAI stays in your wallet; only gas is spent.
- Not audited by a third party. Small on purpose; read it.
