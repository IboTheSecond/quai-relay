import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  RELAY_GAS_FALLBACK, SEND_TO_SELECTOR, encodeSendTo, formatQuai, gasLimitFromEstimate, keccak256, maxSendable, parseAmountToWei,
  toChecksumAddress, validateDestination,
} from '../relay-core.js';

const enc = (s) => new TextEncoder().encode(s);

test('keccak-256 matches the published vectors', () => {
  assert.equal(keccak256(enc('')), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256(enc('abc')), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  // crosses the 136-byte rate boundary, so multi-block absorption is exercised
  assert.equal(keccak256(enc('a'.repeat(200))).length, 64);
  assert.notEqual(keccak256(enc('a'.repeat(135))), keccak256(enc('a'.repeat(136))));
});

test('the selector is really keccak("sendTo(address)"), not a hand-typed constant', () => {
  assert.equal(`0x${keccak256(enc('sendTo(address)')).slice(0, 8)}`, SEND_TO_SELECTOR);
});

// Test vectors are PUBLIC CONTRACTS on purpose — this repository is published, and a wallet
// address in a test file is a person. The relay itself, a WQUAI token and a router: all three are
// live on Quai mainnet and were accepted by its RPC, which rejects a bad checksum outright.
const RELAY = '0x003D2EC4C1Ff5e98898fEa6C6D1AAaA48FaDc11A'; // v2, 2026-11-02
const RELAY_V1 = '0x0031B09e63592B713768761cdDACC603974c10bD'; // retired, named in the docs only
const WQUAI = '0x006C3e2AaAE5DB1bCd11A1a097cE572312EADdBB';
const ROUTER = '0x000284FD8Df039CFF2949b62D854dc43c2Eae6E1';

test('checksums match addresses the chain itself accepted', () => {
  assert.equal(toChecksumAddress(RELAY.toLowerCase()), RELAY);
  assert.equal(toChecksumAddress(RELAY_V1.toLowerCase()), RELAY_V1);
  assert.equal(toChecksumAddress(WQUAI.toLowerCase()), WQUAI);
  assert.equal(toChecksumAddress(ROUTER.toLowerCase()), ROUTER);
  assert.equal(toChecksumAddress(WQUAI.toUpperCase().replace('0X', '0x')), WQUAI);
  assert.throws(() => toChecksumAddress('0x1234'));
});

test('destinations that would lose the money are refused, not warned about', () => {
  const good = WQUAI;
  assert.deepEqual(validateDestination(good), { ok: true, address: good, reason: null });
  assert.equal(validateDestination(good.toLowerCase()).address, good); // lowercase is fine, gets checksummed
  assert.equal(validateDestination('').ok, false);
  assert.equal(validateDestination('0x1234').ok, false);
  assert.match(validateDestination('0x01' + 'ab'.repeat(19)).reason, /Cyprus-1/);
  // one character changed in a mixed-case address: the checksum catches it
  // Flip the final hex digit to something that cannot also be the correct one.
  const typo = good.slice(0, -1) + (good.slice(-1).toUpperCase() === 'B' ? 'C' : 'B');
  assert.match(validateDestination(typo).reason, /typo/);
  assert.match(validateDestination(good, good.toLowerCase()).reason, /sending from/);
});

test('a Qi-ledger address starts 0x00 too, and is refused at both edges of the ledger bit', () => {
  // On relay v1 a send to one burned the whole gas limit; v2 refuses it, the page refuses it first.
  assert.match(validateDestination('0x0080' + '00'.repeat(18)).reason, /Qi address/);
  assert.match(validateDestination('0x00ff' + 'ff'.repeat(18)).reason, /Qi address/);
  assert.equal(validateDestination('0x007f' + 'ff'.repeat(18)).ok, true);
});

test('the gas limit is the live estimate plus 20%, or a measured fallback — never a guess that is too low', () => {
  // A never-used recipient needs ~98k on mainnet (2026-11-02); the old fixed 60k reverted.
  assert.equal(gasLimitFromEstimate(98233n), 117879n);
  assert.equal(gasLimitFromEstimate(null), RELAY_GAS_FALLBACK);
  assert.equal(gasLimitFromEstimate(0n), RELAY_GAS_FALLBACK);
  assert.ok(RELAY_GAS_FALLBACK >= 130000n);
});

test('the page sends to relay v2 and takes its gas limit from the estimate', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, new RegExp(`const RELAY = '${RELAY}'`));
  assert.doesNotMatch(app, /0x0031B09e/i);
  assert.doesNotMatch(app, /GAS_LIMIT = 60000n/);
});

test('"send everything" keeps the fee back and never goes negative', () => {
  const Q = 10n ** 18n;
  const r = maxSendable(100n * Q, 60000n, 40_000_000_000_000n); // 60k gas at 40,000 gwei
  assert.equal(r.gasCost, (60000n * 40_000_000_000_000n * 125n) / 100n);
  assert.equal(r.sendable + r.gasCost, 100n * Q);
  assert.equal(maxSendable(1n, 60000n, 40_000_000_000_000n).sendable, 0n);
  assert.equal(maxSendable(0n, 60000n, 1n).sendable, 0n);
  assert.equal(maxSendable(100n * Q, null, null).sendable, 0n); // unknown fee: refuse, never guess
});

test('amount parsing and display', () => {
  assert.equal(parseAmountToWei('1'), 10n ** 18n);
  assert.equal(parseAmountToWei('0.5'), 5n * 10n ** 17n);
  assert.equal(parseAmountToWei('.25'), 25n * 10n ** 16n);
  for (const bad of ['', '.', 'abc', '-1', '1e5', '0', '1.0000000000000000001']) assert.equal(parseAmountToWei(bad), null, bad);
  assert.equal(formatQuai(1234567n * 10n ** 18n + 5n * 10n ** 17n), '1,234,567.5');
  assert.equal(formatQuai(null), '—');
});

test('calldata is selector + the recipient, left-padded to 32 bytes', () => {
  const data = encodeSendTo(WQUAI);
  assert.equal(data.length, 2 + 8 + 64);
  assert.equal(data, '0xe6d25245' + '000000000000000000000000' + '006c3e2aaae5db1bcd11a1a097ce572312eaddbb');
});

test('the page ships no secrets, no trackers and no remote code', () => {
  // index.html + app.js + relay-core.js are everything the browser ever loads.
  const html = ['../index.html', '../app.js', '../relay-core.js'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join(' ');
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i, 'no remote scripts');
  assert.doesNotMatch(html, /googletagmanager|gtag\(|analytics|segment\.io|hotjar|sentry/i, 'no trackers');
  // The page SAYS "private key" (to promise it never asks for one), so the fence looks for key
  // MATERIAL and key HANDLING, not the phrase: a 32-byte hex literal, or anything assigned/read
  // that is named like a key or a seed.
  assert.doesNotMatch(html, /(?:0x)?[0-9a-fA-F]{64}/, 'no 32-byte hex literal');
  assert.doesNotMatch(html, /(?:private[_-]?key|privkey|mnemonic|seed[_-]?phrase|secret)\s*[:=(]/i, 'nothing handles a key or seed');
  assert.doesNotMatch(html, /type=["']password["']/i, 'no secret input field');
  assert.doesNotMatch(html, /localStorage|sessionStorage|document\.cookie/, 'stores nothing');
  // The only hosts the page may talk to: the Quai RPC, and the explorer as a plain link.
  const hosts = [...html.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase());
  for (const h of hosts) assert.ok(['rpc.quai.network', 'quaiscan.io', 'github.com', 'www.w3.org'].includes(h), `unexpected host ${h}`);
});

// This repository is meant to be PUBLISHED — to IPFS, where it is permanent, and to a public git
// host. An address in a file is a person unless it is a contract, and the first version of this
// file used a private individual's wallet as a checksum vector. Every address that ships here must
// therefore be one of the public contracts above, and this walks the actual files to prove it.
test('no address in any shipped file is anything but a known public contract', async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const ALLOWED = new Set([RELAY, RELAY_V1, WQUAI, ROUTER].map((a) => a.toLowerCase()));

  const files = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      if (name === '.git' || name === 'node_modules') continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|mjs|cjs|json|md|html|sol|txt)$/.test(name)) files.push(full);
    }
  })(ROOT);

  assert.ok(files.length >= 8, `expected to walk the repo, found ${files.length} files`);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    // Bounded on both sides, or a 32-byte transaction hash matches on its own first 40 digits.
    for (const match of text.match(/(?<![0-9a-fA-F])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) || []) {
      // A run of the same digit is placeholder/padding in a test or a doc, not somebody's wallet.
      if (/^0x(.)\1{39}$/.test(match)) continue;
      assert.ok(
        ALLOWED.has(match.toLowerCase()),
        `${file.slice(ROOT.length)}: ${match} is not one of this repo's known public contracts — ` +
          `if it is a person's wallet it must not ship, and if it is a contract add it to the list`,
      );
    }
  }
});
