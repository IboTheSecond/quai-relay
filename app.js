// app.js — the page's behaviour. All the money logic is in relay-core.js (tested); this file only
// talks to the wallet and the public RPC, and draws the result.
import { RELAY_GAS_FALLBACK, encodeSendTo, formatQuai, gasLimitFromEstimate, maxSendable, parseAmountToWei, toChecksumAddress, toHex, validateDestination } from './relay-core.js';

const RPC_URL = 'https://rpc.quai.network/cyprus1';
const EXPLORER = 'https://quaiscan.io';
// QuaiRelay v2 on Quai mainnet (Cyprus-1). Source: contracts/QuaiRelay.sol in this repository.
const RELAY = '0x003D2EC4C1Ff5e98898fEa6C6D1AAaA48FaDc11A';

const $ = (id) => document.getElementById(id);
// gasLimit: the live estimate of a sendTo to a never-used recipient (the costliest case) + 20%,
// or the measured fallback. It is both what the wallet is handed and what "send everything" keeps back.
const state = { account: null, balance: null, gasPrice: null, gasLimit: RELAY_GAS_FALLBACK, mode: 'max', busy: false };
// A random Cyprus-1 Quai-ledger address nobody has used: the costliest recipient to pay.
const freshRecipient = () => `0x0000${[...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

const wallet = () => window.pelagus || window.quai || window.ethereum || null;

async function walletRequest(quaiMethod, ethMethod, params) {
  const w = wallet();
  if (!w) throw new Error('No wallet found in this browser. Open this page inside your wallet app.');
  try { return await w.request({ method: quaiMethod, params }); }
  catch (err) {
    // Only fall back when the wallet does not know the quai_* name — never on a user rejection.
    if (err && (err.code === 4001 || /reject|denied/i.test(String(err.message)))) throw err;
    return w.request({ method: ethMethod, params });
  }
}

async function rpc(method, params) {
  const res = await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || 'RPC error');
  return json.result;
}

async function refresh() {
  if (!state.account) return;
  try {
    const [bal, price] = await Promise.all([rpc('quai_getBalance', [state.account, 'latest']), rpc('quai_gasPrice', [])]);
    state.balance = BigInt(bal);
    state.gasPrice = BigInt(price);
  } catch {
    state.balance = null; // unknown — shown as "—", never as 0
    state.gasPrice = null;
  }
  try {
    // No `from`: the estimate has to work for a wallet whose whole balance is the value.
    const est = await rpc('quai_estimateGas', [{ to: RELAY, value: '0x1', data: encodeSendTo(freshRecipient()) }]);
    state.gasLimit = gasLimitFromEstimate(BigInt(est));
  } catch {
    state.gasLimit = RELAY_GAS_FALLBACK;
  }
  render();
}

function plan() {
  const dest = validateDestination($('to').value, state.account);
  if (!dest.ok) return { ok: false, reason: $('to').value.trim() ? dest.reason : '' };
  const max = maxSendable(state.balance, state.gasLimit, state.gasPrice);
  if (max.sendable <= 0n) return { ok: false, reason: max.reason, gasCost: max.gasCost };
  if (state.mode === 'max') return { ok: true, to: dest.address, value: max.sendable, gasCost: max.gasCost };
  const typed = parseAmountToWei($('amount').value);
  if (typed === null) return { ok: false, reason: 'Enter an amount to send.', gasCost: max.gasCost };
  if (typed > max.sendable) return { ok: false, reason: 'That is more than this wallet can send once the network fee is covered.', gasCost: max.gasCost };
  return { ok: true, to: dest.address, value: typed, gasCost: max.gasCost };
}

function render(message, kind) {
  $('from').textContent = state.account ? `${state.account.slice(0, 8)}…${state.account.slice(-6)}` : 'Not connected';
  $('balance').textContent = state.balance === null ? '—' : `${formatQuai(state.balance)} QUAI`;
  $('connect').hidden = Boolean(state.account);
  $('form').hidden = !state.account;
  $('amount').hidden = state.mode !== 'some';
  $('mode-max').setAttribute('aria-pressed', String(state.mode === 'max'));
  $('mode-some').setAttribute('aria-pressed', String(state.mode === 'some'));
  const p = state.account ? plan() : { ok: false, reason: '' };
  $('receive').textContent = p.ok ? `${formatQuai(p.value)} QUAI` : '—';
  $('fee').textContent = p.gasCost ? `${formatQuai(p.gasCost)} QUAI` : '—';
  $('send').disabled = state.busy || !p.ok;
  $('send').textContent = state.busy ? 'Sending…' : state.mode === 'max' ? 'Send everything' : 'Send';
  const status = $('status');
  status.className = `note${kind ? ` ${kind}` : ''}`;
  status.textContent = message ?? (p.ok ? '' : p.reason || '');
}

async function connect() {
  try {
    const accounts = await walletRequest('quai_requestAccounts', 'eth_requestAccounts', []);
    if (!accounts || !accounts[0]) throw new Error('The wallet returned no account.');
    state.account = toChecksumAddress(accounts[0]); // wallets hand back lowercase; the RPC rejects that
    render();
    await refresh();
  } catch (err) {
    render(err?.message || 'Could not connect.', 'err');
  }
}

async function send() {
  const p = plan();
  if (!p.ok || state.busy) return;
  state.busy = true;
  render('Approve it in your wallet…');
  try {
    const tx = { from: state.account, to: RELAY, value: toHex(p.value), data: encodeSendTo(p.to), gas: toHex(state.gasLimit) };
    const hash = await walletRequest('quai_sendTransaction', 'eth_sendTransaction', [tx]);
    state.busy = false;
    const status = $('status');
    render('', 'ok');
    status.className = 'note ok';
    status.textContent = 'Sent. ';
    const link = document.createElement('a');
    link.href = `${EXPLORER}/tx/${encodeURIComponent(String(hash))}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'View it on the explorer';
    status.appendChild(link);
    setTimeout(refresh, 8000);
  } catch (err) {
    state.busy = false;
    const rejected = err && (err.code === 4001 || /reject|denied/i.test(String(err.message)));
    render(rejected ? 'Cancelled in the wallet — nothing was sent.' : (err?.message || 'The transfer failed.'), rejected ? '' : 'err');
  }
}

$('relay-link').href = `${EXPLORER}/address/${RELAY}`;
$('relay-link').textContent = RELAY;
$('connect').addEventListener('click', connect);
$('send').addEventListener('click', send);
$('to').addEventListener('input', () => render());
$('amount').addEventListener('input', () => render());
$('mode-max').addEventListener('click', () => { state.mode = 'max'; render(); });
$('mode-some').addEventListener('click', () => { state.mode = 'some'; render(); });
render();
