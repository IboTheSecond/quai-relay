// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/**
 * @title QuaiRelay — send QUAI with a contract call instead of a transfer.
 *
 * Some in-app wallets can call a contract but cannot make a plain value transfer, which leaves the
 * QUAI inside them stuck. This contract turns a transfer into a call: `sendTo(recipient)` with
 * value attached hands that exact value to `recipient` in the same transaction.
 *
 * THERE IS NOTHING TO TRUST HERE, BY CONSTRUCTION:
 *   • It is stateless. No owner, no admin, no fee, no setter, no upgrade, no selfdestruct, no
 *     storage at all — there is no variable anyone could change.
 *   • It never holds funds. The only payable function forwards `msg.value` before it returns, and
 *     reverts the whole transaction if the recipient cannot be paid. There is deliberately NO
 *     `receive()`: a plain transfer to this contract is rejected rather than stranded, because a
 *     contract with no withdraw function must never be able to accumulate a balance.
 *   • The recipient is whoever the caller names, in that same call. Nothing is remembered between
 *     calls and no one else's call can redirect yours.
 *
 * What it cannot protect you from is naming the wrong recipient — the same as any transfer.
 */
contract QuaiRelay {
    event Relayed(address indexed from, address indexed to, uint256 amount);

    /// @notice Forward the attached QUAI to `to`. Reverts if `to` is the zero address, is not a
    ///         Cyprus-1 address (first byte 0x00 — QUAI sent across zones this way is unreachable),
    ///         is a Qi-ledger address (second byte >= 0x80 — on Quai such a call burns the whole gas
    ///         limit instead of reverting cheaply), is this contract, if no value is attached, or if the recipient refuses the payment.
    function sendTo(address payable to) external payable {
        require(msg.value > 0, "Zero amount");
        require(to != address(0), "Zero recipient");
        require(to != address(this), "Recipient is the relay");
        require(uint160(address(to)) >> 152 == 0, "Recipient not Cyprus-1");
        require((uint160(address(to)) >> 144) & 0x80 == 0, "Recipient is a Qi address");
        (bool ok, )= to.call{value: msg.value}("");
        require(ok, "Payout failed");
        emit Relayed(msg.sender, to, msg.value);
    }
}
