// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/**
 * @notice DEMO-ONLY LOCAL STAND-IN CONTRACTS FOR ANVIL INTEGRATION TESTS.
 * These contracts are NOT the production SIC escrow contracts and MUST NEVER
 * be deployed to Base mainnet or used to custody real funds. They implement
 * the minimal ABI surface required to exercise `sic-escrow-mcp` and
 * `sic-escrow-cloudflare-agents` end-to-end against a local Anvil chain.
 */

interface IDemoERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract DemoUSDC {
    string public constant name = "Demo USD Coin";
    string public constant symbol = "USDC";
    uint8 public constant decimals = 6;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor() {
        require(block.chainid != 8453, "DemoUSDC: local Anvil only");
    }

    function mint(address to, uint256 amount) external {
        require(to != address(0), "DemoUSDC: mint to zero");
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 currentAllowance = allowance[from][msg.sender];
        require(currentAllowance >= amount, "DemoUSDC: insufficient allowance");
        if (currentAllowance != type(uint256).max) {
            allowance[from][msg.sender] = currentAllowance - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(to != address(0), "DemoUSDC: transfer to zero");
        uint256 senderBal = balanceOf[from];
        require(senderBal >= amount, "DemoUSDC: insufficient balance");
        balanceOf[from] = senderBal - amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

contract DemoEscrow {
    enum Status {
        None,
        Open,
        Assigned,
        Submitted,
        Disputed,
        Accepted,
        Refunded,
        Resolved,
        Cancelled
    }

    struct Task {
        address poster;
        address worker;
        uint256 amount;
        uint64 deadline;
        uint64 postedAt;
        uint64 submittedAt;
        uint16 feeBpsSnapshot;
        uint8 status;
        bytes32 specHash;
        bytes32 resultHash;
        bytes32 disputeReasonHash;
    }

    uint16 public constant MAX_FEE_BPS = 99;
    string public constant VERSION = "demo-0.1.0";

    address public immutable usdc;
    address public feeRecipient;
    address public arbiter;
    uint16 public feeBps;
    uint64 public reviewWindow;
    bool public newTasksPaused;
    uint256 public nextTaskId = 1;
    uint256 public totalEscrowed;
    uint256 public maxTaskAmount = 100_000_000;
    uint256 public maxTotalEscrowed = 1_000_000_000;
    bool public immutable mainnetEnabled;

    mapping(uint256 => Task) private _tasks;
    uint256 private _locked = 1;

    event TaskPosted(
        uint256 indexed taskId,
        address indexed poster,
        uint256 amount,
        uint64 deadline,
        bytes32 specHash,
        uint16 feeBpsSnapshot
    );
    event TaskAssigned(uint256 indexed taskId, address indexed worker);
    event TaskClaimed(uint256 indexed taskId, address indexed worker);
    event ResultSubmitted(uint256 indexed taskId, address indexed worker, bytes32 resultHash);
    event TaskAccepted(uint256 indexed taskId, address indexed worker, uint256 workerNet, uint256 fee);
    event TaskFinalized(uint256 indexed taskId, address indexed worker, uint256 workerNet, uint256 fee);
    event TaskDisputed(uint256 indexed taskId, address indexed disputedBy, bytes32 reasonHash);
    event DisputeResolved(
        uint256 indexed taskId,
        uint16 workerShareBps,
        uint256 workerNet,
        uint256 posterRefund,
        uint256 fee
    );
    event TaskRefunded(uint256 indexed taskId, address indexed poster, uint256 amount);
    event TaskCancelled(uint256 indexed taskId, address indexed poster, uint256 amount);

    modifier nonReentrant() {
        require(_locked == 1, "DemoEscrow: reentrant");
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(
        address usdc_,
        address feeRecipient_,
        address arbiter_,
        uint16 feeBps_,
        uint64 reviewWindow_,
        bool mainnetEnabled_
    ) {
        require(block.chainid != 8453, "DemoEscrow: local Anvil only");
        require(usdc_ != address(0), "DemoEscrow: zero usdc");
        require(feeRecipient_ != address(0), "DemoEscrow: zero feeRecipient");
        require(arbiter_ != address(0), "DemoEscrow: zero arbiter");
        require(feeBps_ <= MAX_FEE_BPS, "DemoEscrow: fee exceeds max");
        require(reviewWindow_ > 0, "DemoEscrow: zero reviewWindow");

        usdc = usdc_;
        feeRecipient = feeRecipient_;
        arbiter = arbiter_;
        feeBps = feeBps_;
        reviewWindow = reviewWindow_;
        mainnetEnabled = mainnetEnabled_;
        newTasksPaused = false;
    }

    // Compatibility alias getters in case an ABI variant queries alternative casing
    function maxFeeBps() external pure returns (uint16) {
        return MAX_FEE_BPS;
    }

    function version() external pure returns (string memory) {
        return VERSION;
    }

    function MAX_TASK_AMOUNT() external view returns (uint256) {
        return maxTaskAmount;
    }

    function MAX_TOTAL_ESCROWED() external view returns (uint256) {
        return maxTotalEscrowed;
    }

    function MAINNET_ENABLED() external view returns (bool) {
        return mainnetEnabled;
    }

    function getTask(uint256 taskId) external view returns (Task memory) {
        return _tasks[taskId];
    }

    function tasks(uint256 taskId)
        external
        view
        returns (
            address poster,
            address worker,
            uint256 amount,
            uint64 deadline,
            uint64 postedAt,
            uint64 submittedAt,
            uint16 feeBpsSnapshot,
            uint8 status,
            bytes32 specHash,
            bytes32 resultHash,
            bytes32 disputeReasonHash
        )
    {
        Task storage t = _tasks[taskId];
        return (
            t.poster,
            t.worker,
            t.amount,
            t.deadline,
            t.postedAt,
            t.submittedAt,
            t.feeBpsSnapshot,
            t.status,
            t.specHash,
            t.resultHash,
            t.disputeReasonHash
        );
    }

    function quoteFee(uint256 amount) public view returns (uint256 fee, uint256 workerNet) {
        fee = (amount * uint256(feeBps)) / 10_000;
        workerNet = amount - fee;
    }

    function previewRelease(uint256 taskId)
        external
        view
        returns (uint256 workerNet, uint256 fee, uint256 posterRefund)
    {
        Task storage t = _tasks[taskId];
        require(t.status != uint8(Status.None), "DemoEscrow: task not found");
        fee = (t.amount * uint256(t.feeBpsSnapshot)) / 10_000;
        workerNet = t.amount - fee;
        posterRefund = 0;
    }

    function previewResolve(uint256 taskId, uint16 shareBps)
        external
        view
        returns (uint256 workerNet, uint256 fee, uint256 posterRefund, uint256 workerGross)
    {
        return _previewResolve(taskId, shareBps);
    }

    function previewResolve(uint256 taskId, uint256 shareBps)
        external
        view
        returns (uint256 workerNet, uint256 fee, uint256 posterRefund, uint256 workerGross)
    {
        require(shareBps <= 10_000, "DemoEscrow: invalid shareBps");
        return _previewResolve(taskId, uint16(shareBps));
    }

    function _previewResolve(uint256 taskId, uint16 shareBps)
        internal
        view
        returns (uint256 workerNet, uint256 fee, uint256 posterRefund, uint256 workerGross)
    {
        require(shareBps <= 10_000, "DemoEscrow: invalid shareBps");
        Task storage t = _tasks[taskId];
        require(t.status != uint8(Status.None), "DemoEscrow: task not found");
        workerGross = (t.amount * uint256(shareBps)) / 10_000;
        fee = (workerGross * uint256(t.feeBpsSnapshot)) / 10_000;
        workerNet = workerGross - fee;
        posterRefund = t.amount - workerGross;
    }

    function postTask(uint256 amount, uint64 deadline, bytes32 specHash)
        external
        nonReentrant
        returns (uint256)
    {
        return _createTask(amount, deadline, specHash, address(0));
    }

    function postTask(uint256 amount, uint256 deadline, bytes32 specHash)
        external
        nonReentrant
        returns (uint256)
    {
        require(deadline <= type(uint64).max, "DemoEscrow: deadline overflow");
        return _createTask(amount, uint64(deadline), specHash, address(0));
    }

    function postAndAssign(uint256 amount, uint64 deadline, bytes32 specHash, address worker)
        external
        nonReentrant
        returns (uint256)
    {
        require(worker != address(0), "DemoEscrow: zero worker");
        require(worker != msg.sender, "DemoEscrow: poster cannot be worker");
        return _createTask(amount, deadline, specHash, worker);
    }

    function postAndAssign(uint256 amount, uint256 deadline, bytes32 specHash, address worker)
        external
        nonReentrant
        returns (uint256)
    {
        require(deadline <= type(uint64).max, "DemoEscrow: deadline overflow");
        require(worker != address(0), "DemoEscrow: zero worker");
        require(worker != msg.sender, "DemoEscrow: poster cannot be worker");
        return _createTask(amount, uint64(deadline), specHash, worker);
    }

    function _createTask(
        uint256 amount,
        uint64 deadline,
        bytes32 specHash,
        address worker
    ) internal returns (uint256 taskId) {
        require(!newTasksPaused, "DemoEscrow: new tasks paused");
        require(amount > 0, "DemoEscrow: amount is zero");
        require(amount <= maxTaskAmount, "DemoEscrow: exceeds maxTaskAmount");
        require(totalEscrowed + amount <= maxTotalEscrowed, "DemoEscrow: exceeds maxTotalEscrowed");
        require(deadline > block.timestamp, "DemoEscrow: deadline not in future");
        require(specHash != bytes32(0), "DemoEscrow: empty specHash");

        uint16 snap = feeBps;
        taskId = nextTaskId++;
        totalEscrowed += amount;

        Status initialStatus = worker == address(0) ? Status.Open : Status.Assigned;

        _tasks[taskId] = Task({
            poster: msg.sender,
            worker: worker,
            amount: amount,
            deadline: deadline,
            postedAt: uint64(block.timestamp),
            submittedAt: 0,
            feeBpsSnapshot: snap,
            status: uint8(initialStatus),
            specHash: specHash,
            resultHash: bytes32(0),
            disputeReasonHash: bytes32(0)
        });

        require(
            IDemoERC20(usdc).transferFrom(msg.sender, address(this), amount),
            "DemoEscrow: transferFrom failed"
        );

        emit TaskPosted(taskId, msg.sender, amount, deadline, specHash, snap);
        if (worker != address(0)) {
            emit TaskAssigned(taskId, worker);
        }
    }

    function assignWorker(uint256 taskId, address worker) external {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Open), "DemoEscrow: task not open");
        require(msg.sender == t.poster, "DemoEscrow: caller not poster");
        require(worker != address(0) && worker != t.poster, "DemoEscrow: invalid worker");

        t.worker = worker;
        t.status = uint8(Status.Assigned);
        emit TaskAssigned(taskId, worker);
    }

    function claimTask(uint256 taskId) external {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Open), "DemoEscrow: task not open");
        require(msg.sender != t.poster, "DemoEscrow: poster cannot claim");
        require(block.timestamp <= t.deadline, "DemoEscrow: task expired");

        t.worker = msg.sender;
        t.status = uint8(Status.Assigned);
        emit TaskClaimed(taskId, msg.sender);
    }

    function submitResult(uint256 taskId, bytes32 resultHash) external {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Assigned), "DemoEscrow: task not assigned");
        require(msg.sender == t.worker, "DemoEscrow: caller not worker");
        require(block.timestamp <= t.deadline, "DemoEscrow: deadline passed");
        require(resultHash != bytes32(0), "DemoEscrow: empty resultHash");

        t.resultHash = resultHash;
        t.submittedAt = uint64(block.timestamp);
        t.status = uint8(Status.Submitted);
        emit ResultSubmitted(taskId, msg.sender, resultHash);
    }

    function acceptTask(uint256 taskId) external nonReentrant {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Submitted), "DemoEscrow: task not submitted");
        require(msg.sender == t.poster, "DemoEscrow: caller not poster");

        uint256 fee = (t.amount * uint256(t.feeBpsSnapshot)) / 10_000;
        uint256 workerNet = t.amount - fee;

        totalEscrowed -= t.amount;
        t.status = uint8(Status.Accepted);

        if (workerNet > 0) {
            require(IDemoERC20(usdc).transfer(t.worker, workerNet), "DemoEscrow: worker payout failed");
        }
        if (fee > 0) {
            require(IDemoERC20(usdc).transfer(feeRecipient, fee), "DemoEscrow: fee payout failed");
        }

        emit TaskAccepted(taskId, t.worker, workerNet, fee);
    }

    function finalizeTask(uint256 taskId) external nonReentrant {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Submitted), "DemoEscrow: task not submitted");
        require(
            block.timestamp > uint256(t.submittedAt) + uint256(reviewWindow),
            "DemoEscrow: review window active"
        );

        uint256 fee = (t.amount * uint256(t.feeBpsSnapshot)) / 10_000;
        uint256 workerNet = t.amount - fee;

        totalEscrowed -= t.amount;
        t.status = uint8(Status.Accepted);

        if (workerNet > 0) {
            require(IDemoERC20(usdc).transfer(t.worker, workerNet), "DemoEscrow: worker payout failed");
        }
        if (fee > 0) {
            require(IDemoERC20(usdc).transfer(feeRecipient, fee), "DemoEscrow: fee payout failed");
        }

        emit TaskFinalized(taskId, t.worker, workerNet, fee);
    }

    function disputeTask(uint256 taskId, bytes32 reasonHash) external {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Submitted), "DemoEscrow: task not submitted");
        require(
            msg.sender == t.poster || msg.sender == t.worker,
            "DemoEscrow: caller not party"
        );
        require(
            block.timestamp <= uint256(t.submittedAt) + uint256(reviewWindow),
            "DemoEscrow: review window expired"
        );
        require(reasonHash != bytes32(0), "DemoEscrow: empty reasonHash");

        t.disputeReasonHash = reasonHash;
        t.status = uint8(Status.Disputed);
        emit TaskDisputed(taskId, msg.sender, reasonHash);
    }

    function resolveDispute(uint256 taskId, uint16 shareBps) external nonReentrant {
        _resolveDispute(taskId, shareBps);
    }

    function resolveDispute(uint256 taskId, uint256 shareBps) external nonReentrant {
        require(shareBps <= 10_000, "DemoEscrow: invalid shareBps");
        _resolveDispute(taskId, uint16(shareBps));
    }

    function _resolveDispute(uint256 taskId, uint16 shareBps) internal {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Disputed), "DemoEscrow: task not disputed");
        require(msg.sender == arbiter, "DemoEscrow: caller not arbiter");
        require(shareBps <= 10_000, "DemoEscrow: invalid shareBps");

        uint256 workerGross = (t.amount * uint256(shareBps)) / 10_000;
        uint256 fee = (workerGross * uint256(t.feeBpsSnapshot)) / 10_000;
        uint256 workerNet = workerGross - fee;
        uint256 posterRefund = t.amount - workerGross;

        totalEscrowed -= t.amount;
        t.status = uint8(Status.Resolved);

        if (workerNet > 0) {
            require(IDemoERC20(usdc).transfer(t.worker, workerNet), "DemoEscrow: worker payout failed");
        }
        if (posterRefund > 0) {
            require(IDemoERC20(usdc).transfer(t.poster, posterRefund), "DemoEscrow: poster refund failed");
        }
        if (fee > 0) {
            require(IDemoERC20(usdc).transfer(feeRecipient, fee), "DemoEscrow: fee payout failed");
        }

        emit DisputeResolved(taskId, shareBps, workerNet, posterRefund, fee);
    }

    function refundTask(uint256 taskId) external nonReentrant {
        Task storage t = _tasks[taskId];
        require(
            t.status == uint8(Status.Open) || t.status == uint8(Status.Assigned),
            "DemoEscrow: task not refundable"
        );
        require(block.timestamp > t.deadline, "DemoEscrow: deadline not reached");

        totalEscrowed -= t.amount;
        t.status = uint8(Status.Refunded);
        require(IDemoERC20(usdc).transfer(t.poster, t.amount), "DemoEscrow: refund failed");

        emit TaskRefunded(taskId, t.poster, t.amount);
    }

    function cancelTask(uint256 taskId) external nonReentrant {
        Task storage t = _tasks[taskId];
        require(t.status == uint8(Status.Open), "DemoEscrow: task not open");
        require(msg.sender == t.poster, "DemoEscrow: caller not poster");

        totalEscrowed -= t.amount;
        t.status = uint8(Status.Cancelled);
        require(IDemoERC20(usdc).transfer(t.poster, t.amount), "DemoEscrow: cancel refund failed");

        emit TaskCancelled(taskId, t.poster, t.amount);
    }
}
