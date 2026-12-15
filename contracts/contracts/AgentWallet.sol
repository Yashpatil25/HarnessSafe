// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title AgentWallet
/// @notice A stablecoin wallet an AI agent can spend from, inside rules its human owner sets onchain:
///         - payees must be allowlisted
///         - every payment is capped per transaction and per UTC day
///         - payments above `approvalThreshold` wait for the owner to approve or reject
///         - every executed payment is recorded onchain
contract AgentWallet is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Pending,
        Executed,
        Rejected
    }

    struct Payment {
        address to;
        uint256 amount;
        bytes32 ref; // service-issued request id, lets the payee bind a payment to one API call
        string memo;
        uint64 timestamp;
        bool ownerApproved;
    }

    struct Request {
        address to;
        uint256 amount;
        bytes32 ref;
        string memo;
        uint64 createdAt;
        Status status;
    }

    IERC20 public immutable token;
    address public agent;
    uint256 public perTxLimit;
    uint256 public dailyLimit;
    uint256 public approvalThreshold;
    uint256 public spentToday;
    uint256 public currentDay;

    mapping(address => bool) public allowlisted;
    mapping(bytes32 => bool) public refUsed;

    Payment[] private _payments;
    Request[] private _requests;

    event PaymentMade(
        uint256 indexed paymentId, address indexed to, uint256 amount, bytes32 indexed ref, string memo, bool ownerApproved
    );
    event ApprovalRequested(uint256 indexed requestId, address indexed to, uint256 amount, bytes32 indexed ref, string memo);
    event RequestApproved(uint256 indexed requestId);
    event RequestRejected(uint256 indexed requestId);
    event LimitsUpdated(uint256 perTxLimit, uint256 dailyLimit, uint256 approvalThreshold);
    event AllowlistUpdated(address indexed payee, bool allowed);
    event AgentUpdated(address indexed agent);
    event Withdrawn(address indexed to, uint256 amount);

    error NotAgent();
    error ZeroAddress();
    error ZeroAmount();
    error NotAllowlisted(address payee);
    error OverPerTxLimit(uint256 amount, uint256 limit);
    error OverDailyLimit(uint256 amount, uint256 remaining);
    error RefAlreadyUsed(bytes32 ref);
    error NotPending(uint256 requestId);
    error InvalidLimits();

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    constructor(
        IERC20 token_,
        address owner_,
        address agent_,
        uint256 perTxLimit_,
        uint256 dailyLimit_,
        uint256 approvalThreshold_
    ) Ownable(owner_) {
        if (address(token_) == address(0) || agent_ == address(0)) revert ZeroAddress();
        token = token_;
        agent = agent_;
        _setLimits(perTxLimit_, dailyLimit_, approvalThreshold_);
        emit AgentUpdated(agent_);
    }

    // ---------------------------------------------------------------- agent

    /// @notice Agent pays `to`. Small payments execute now; larger ones become an approval request.
    /// @return executed true if paid now, false if queued for owner approval
    /// @return requestId id of the approval request (only meaningful when executed == false)
    function pay(address to, uint256 amount, bytes32 ref, string calldata memo)
        external
        onlyAgent
        whenNotPaused
        nonReentrant
        returns (bool executed, uint256 requestId)
    {
        if (!allowlisted[to]) revert NotAllowlisted(to);
        if (amount == 0) revert ZeroAmount();
        if (amount > perTxLimit) revert OverPerTxLimit(amount, perTxLimit);
        if (refUsed[ref]) revert RefAlreadyUsed(ref);
        refUsed[ref] = true;

        if (amount > approvalThreshold) {
            requestId = _requests.length;
            _requests.push(Request(to, amount, ref, memo, uint64(block.timestamp), Status.Pending));
            emit ApprovalRequested(requestId, to, amount, ref, memo);
            return (false, requestId);
        }

        _rollDay();
        uint256 remaining = dailyLimit > spentToday ? dailyLimit - spentToday : 0;
        if (amount > remaining) revert OverDailyLimit(amount, remaining);
        spentToday += amount;
        _execute(to, amount, ref, memo, false);
        return (true, 0);
    }

    // ---------------------------------------------------------------- owner

    /// @notice Owner approves a queued payment. It counts toward today's spend but is not capped by it,
    ///         since the human explicitly signed off.
    function approve(uint256 requestId) external onlyOwner nonReentrant {
        Request storage r = _pendingRequest(requestId);
        if (!allowlisted[r.to]) revert NotAllowlisted(r.to); // owner may have revoked the payee since
        r.status = Status.Executed;
        _rollDay();
        spentToday += r.amount;
        emit RequestApproved(requestId);
        _execute(r.to, r.amount, r.ref, r.memo, true);
    }

    function reject(uint256 requestId) external onlyOwner {
        _pendingRequest(requestId).status = Status.Rejected;
        emit RequestRejected(requestId);
    }

    function setLimits(uint256 perTxLimit_, uint256 dailyLimit_, uint256 approvalThreshold_) external onlyOwner {
        _setLimits(perTxLimit_, dailyLimit_, approvalThreshold_);
    }

    function setAllowlisted(address payee, bool allowed) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        allowlisted[payee] = allowed;
        emit AllowlistUpdated(payee, allowed);
    }

    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        emit AgentUpdated(agent_);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    // ---------------------------------------------------------------- views

    function remainingToday() external view returns (uint256) {
        if (block.timestamp / 1 days != currentDay) return dailyLimit;
        return dailyLimit > spentToday ? dailyLimit - spentToday : 0;
    }

    // shortcut: returns whole arrays, fine for a demo; add paging if thousands of payments accumulate
    function getPayments() external view returns (Payment[] memory) {
        return _payments;
    }

    function getRequests() external view returns (Request[] memory) {
        return _requests;
    }

    function getRequest(uint256 requestId) external view returns (Request memory) {
        return _requests[requestId];
    }

    // ---------------------------------------------------------------- internal

    function _execute(address to, uint256 amount, bytes32 ref, string memory memo, bool ownerApproved) private {
        uint256 id = _payments.length;
        _payments.push(Payment(to, amount, ref, memo, uint64(block.timestamp), ownerApproved));
        emit PaymentMade(id, to, amount, ref, memo, ownerApproved);
        token.safeTransfer(to, amount);
    }

    function _pendingRequest(uint256 requestId) private view returns (Request storage r) {
        if (requestId >= _requests.length) revert NotPending(requestId);
        r = _requests[requestId];
        if (r.status != Status.Pending) revert NotPending(requestId);
    }

    function _rollDay() private {
        uint256 day = block.timestamp / 1 days;
        if (day != currentDay) {
            currentDay = day;
            spentToday = 0;
        }
    }

    function _setLimits(uint256 perTxLimit_, uint256 dailyLimit_, uint256 approvalThreshold_) private {
        if (perTxLimit_ == 0 || dailyLimit_ == 0 || approvalThreshold_ > perTxLimit_) revert InvalidLimits();
        perTxLimit = perTxLimit_;
        dailyLimit = dailyLimit_;
        approvalThreshold = approvalThreshold_;
        emit LimitsUpdated(perTxLimit_, dailyLimit_, approvalThreshold_);
    }
}
