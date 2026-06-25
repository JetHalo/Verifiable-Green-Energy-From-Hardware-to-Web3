// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

// ============================================================
//  绿电交易市场 GreenEnergyMarketplace
//  买卖 GreenEnergyCredit(ERC-1155,1 单位 = 1 度)。
//  托管式:挂单时把额度转进本合约,卖出/撤单再转出。支持部分购买。
// ============================================================
contract GreenEnergyMarketplace is ERC1155Holder, ReentrancyGuard {
    IERC1155 public immutable credit;     // 绿电额度合约地址
    uint256  public constant GEC = 0;     // token id

    struct Listing {
        address seller;
        uint256 amount;        // 还在卖的度数
        uint256 pricePerUnit;  // 每度价格(wei)
        bool    active;
    }
    uint256 public nextId = 1;
    mapping(uint256 => Listing) public listings;

    event Listed(uint256 indexed id, address indexed seller, uint256 amount, uint256 pricePerUnit);
    event Bought(uint256 indexed id, address indexed buyer, uint256 amount, uint256 paid);
    event Cancelled(uint256 indexed id);

    constructor(address _credit) {
        credit = IERC1155(_credit);
    }

    /// 挂单:把 amount 度托管进市场,定价 pricePerUnit(wei/度)。
    /// 卖家需先在额度合约上 setApprovalForAll(本市场, true)。
    function list(uint256 amount, uint256 pricePerUnit) external returns (uint256) {
        require(amount > 0, "amount=0");
        require(pricePerUnit > 0, "price=0");
        credit.safeTransferFrom(msg.sender, address(this), GEC, amount, "");
        uint256 id = nextId++;
        listings[id] = Listing(msg.sender, amount, pricePerUnit, true);
        emit Listed(id, msg.sender, amount, pricePerUnit);
        return id;
    }

    /// 买:买 buyAmount 度(可部分买),需正好支付 buyAmount * pricePerUnit。
    function buy(uint256 id, uint256 buyAmount) external payable nonReentrant {
        Listing storage l = listings[id];
        require(l.active, "inactive");
        require(buyAmount > 0 && buyAmount <= l.amount, "bad amount");
        uint256 cost = buyAmount * l.pricePerUnit;
        require(msg.value == cost, "wrong payment");

        l.amount -= buyAmount;
        if (l.amount == 0) l.active = false;

        credit.safeTransferFrom(address(this), msg.sender, GEC, buyAmount, "");
        (bool ok, ) = payable(l.seller).call{value: msg.value}("");
        require(ok, "pay seller failed");

        emit Bought(id, msg.sender, buyAmount, cost);
    }

    /// 撤单:把剩余度数退回卖家。
    function cancel(uint256 id) external nonReentrant {
        Listing storage l = listings[id];
        require(l.active, "inactive");
        require(msg.sender == l.seller, "not seller");
        uint256 remaining = l.amount;
        l.amount = 0;
        l.active = false;
        credit.safeTransferFrom(address(this), l.seller, GEC, remaining, "");
        emit Cancelled(id);
    }
}
