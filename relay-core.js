// relay-core.js — every piece of logic the page uses, with no DOM and no network, so it can be
// tested in plain Node (see test/relay-core.test.mjs). index.html inlines nothing else.
//
// There are exactly three jobs here, and each one is a way to lose money if it is wrong:
//   1. checksum an address (Quai's RPC REJECTS an un-checksummed address outright),
//   2. decide whether a destination is safe to send to,
//   3. work out how much can be sent once the network fee is kept back.

// ---- keccak-256 (FIPS-202 sponge with Keccak padding 0x01) -------------------------------------
// Needed only for EIP-55 checksums. Self-contained on purpose: a page that moves money should not
// load code from a CDN. Verified against known vectors in the tests.
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const MASK = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK);

function keccakF(s) {
  for (let round = 0; round < 24; round += 1) {
    const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let x = 0; x < 5; x += 1) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) s[x + y] ^= d;
    }
    const b = new Array(25).fill(0n);
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) b[y + ((2 * x + 3 * y) % 5) * 5] = rotl(s[x + 5 * y], ROT[x + 5 * y]);
    }
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x += 1) s[x + y] = b[x + y] ^ (~b[((x + 1) % 5) + y] & MASK & b[((x + 2) % 5) + y]);
    }
    s[0] ^= RC[round];
  }
}

/** keccak-256 of a byte array → lowercase hex without 0x. */
export function keccak256(bytes) {
  const rate = 136;
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate);
  padded.set(bytes);
  padded[bytes.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i += 1) {
      let w = 0n;
      for (let j = 7; j >= 0; j -= 1) w = (w << 8n) | BigInt(padded[off + i * 8 + j]);
      s[i] ^= w;
    }
    keccakF(s);
  }
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 8; j += 1) out += Number((s[i] >> BigInt(8 * j)) & 0xffn).toString(16).padStart(2, '0');
  }
  return out;
}

// ---- addresses ---------------------------------------------------------------------------------

/** EIP-55 checksum. Accepts any casing; throws on anything that is not 20 bytes of hex. */
export function toChecksumAddress(input) {
  const hex = String(input || '').trim().replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error('not an address');
  const hash = keccak256(new TextEncoder().encode(hex));
  let out = '0x';
  for (let i = 0; i < 40; i += 1) out += parseInt(hash[i], 16) >= 8 ? hex[i].toUpperCase() : hex[i];
  return out;
}

/**
 * Is this a destination we are willing to send to? Quai addresses are zone-bound: Cyprus-1
 * addresses start 0x00. Anything else is REFUSED rather than warned about, because QUAI sent to
 * another zone this way cannot be recovered. A mixed-case address whose checksum does not match is
 * refused too — that is exactly what a checksum is for (one mistyped character).
 */
export function validateDestination(input, self = null) {
  const value = String(input || '').trim();
  if (!value) return { ok: false, reason: 'Paste the address the QUAI should go to.' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return { ok: false, reason: 'That is not a wallet address — it should be 42 characters starting with 0x.' };
  if (!/^0x00/.test(value)) return { ok: false, reason: 'That address is not in Cyprus-1 (it does not start 0x00). QUAI sent there would be out of reach.' };
  // Qi-ledger addresses start 0x00 too; their second byte is 0x80 or above. QUAI cannot go there.
  if (/^0x00[89a-fA-F]/.test(value)) return { ok: false, reason: 'That is a Qi address — QUAI can’t be sent to it. Use the wallet’s Quai address (its second byte is below 0x80).' };
  const checksummed = toChecksumAddress(value);
  const body = value.slice(2);
  const mixedCase = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (mixedCase && checksummed !== value) return { ok: false, reason: 'That address has a typo in it (its checksum does not match). Copy and paste it again.' };
  if (self && checksummed.toLowerCase() === String(self).toLowerCase()) return { ok: false, reason: 'That is the wallet you are sending from.' };
  return { ok: true, address: checksummed, reason: null };
}

// ---- amounts -----------------------------------------------------------------------------------

/** The most that can be sent: balance minus the call's own gas, with headroom. Never negative. */
export function maxSendable(balanceWei, gasLimit, gasPriceWei, bufferPct = 25) {
  if (typeof balanceWei !== 'bigint' || balanceWei <= 0n) return { sendable: 0n, gasCost: 0n, reason: 'This wallet has no QUAI.' };
  if (typeof gasLimit !== 'bigint' || typeof gasPriceWei !== 'bigint' || gasLimit <= 0n || gasPriceWei <= 0n) {
    return { sendable: 0n, gasCost: 0n, reason: 'Could not read the network fee — try again in a moment.' };
  }
  const gasCost = (gasLimit * gasPriceWei * BigInt(100 + bufferPct)) / 100n;
  if (gasCost >= balanceWei) return { sendable: 0n, gasCost, reason: 'The balance is too small to cover its own network fee.' };
  return { sendable: balanceWei - gasCost, gasCost, reason: null };
}

/**
 * Measured on Quai mainnet 2026-11-02: sendTo to a never-used recipient estimates ~98k gas, to a
 * used one ~44k. Used only when the node gives no estimate; it covers the worst case with headroom.
 */
export const RELAY_GAS_FALLBACK = 130000n;

/** The live estimate plus 20% headroom, or the fallback when there is no usable estimate. */
export function gasLimitFromEstimate(estimate) {
  if (typeof estimate !== 'bigint' || estimate <= 0n) return RELAY_GAS_FALLBACK;
  return (estimate * 120n) / 100n;
}

/** "12.5" → wei, or null when it is not a usable positive number. */
export function parseAmountToWei(input, decimals = 18) {
  const raw = String(input ?? '').trim();
  if (!raw || raw === '.' || !/^\d*\.?\d*$/.test(raw)) return null;
  const [whole = '0', frac = ''] = raw.split('.');
  if (frac.length > decimals) return null;
  const wei = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return wei > 0n ? wei : null;
}

export function formatQuai(wei, places = 6) {
  if (typeof wei !== 'bigint') return '—';
  const s = wei.toString().padStart(19, '0');
  const whole = s.slice(0, -18).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = s.slice(-18, -18 + places).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

// ---- the call ----------------------------------------------------------------------------------

/** keccak("sendTo(address)")[0..4] — asserted against the hash in the tests, never hand-typed trust. */
export const SEND_TO_SELECTOR = '0xe6d25245';

/** Calldata for QuaiRelay.sendTo(to). */
export function encodeSendTo(to) {
  return SEND_TO_SELECTOR + toChecksumAddress(to).slice(2).toLowerCase().padStart(64, '0');
}

export const toHex = (n) => `0x${BigInt(n).toString(16)}`;
