// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Strings.sol";
import "@openzeppelin/contracts/utils/Base64.sol";

// ============================================================
//  绿电额度 GreenEnergyCredit (ERC-1155,可拆分/可合成)
//  1 个单位 = 1 度电。mint 数量 = 总发电量这次 − 上次的差额(整数度)。
//  mint 必须先通过 zkVerify 在 Base 上的【真实】聚合校验才放行(无 Mock)。
// ============================================================

// zkVerify 部署在 Base Sepolia 上的聚合验证器(实测地址 0x0807C544D38aE7729f8798388d89Be6502A1e8A8)
interface IZkVerifyAggregation {
    function verifyProofAggregation(
        uint256 domainId,
        uint256 aggregationId,
        bytes32 leaf,
        bytes32[] calldata merklePath,
        uint256 leafCount,
        uint256 index
    ) external view returns (bool);
}

contract GreenEnergyCredit is ERC1155, Ownable {
    uint256 public constant GEC = 0;                 // 单一可互换 token id:绿电额度,1 单位 = 1 度

    IZkVerifyAggregation public zkVerify;            // 真实 zkVerify 聚合验证器
    uint256 public domainId;                         // zkVerify 聚合域 id(Base = 2)

    mapping(bytes32 => uint256) public lastTo;       // deviceKeyHash => 已铸到的累计度
    mapping(uint256 => bool)   public usedAgg;       // aggregationId 是否已用过(防重复铸)

    event Minted(
        address indexed to, bytes32 indexed deviceKeyHash,
        uint256 fromKwh, uint256 toKwh, uint256 amount,
        uint256 aggregationId, bytes32 leaf
    );

    constructor(address _zkVerify, uint256 _domainId) ERC1155("") Ownable(msg.sender) {
        zkVerify = IZkVerifyAggregation(_zkVerify);
        domainId = _domainId;
    }

    /// 铸造绿电额度(必须先通过 zkVerify 在 Base 上的真实聚合校验)。
    /// leaf / merklePath / leafCount / index / aggregationId 全部来自 Kurier 聚合回执。
    /// amount = toKwh − fromKwh 个单位,铸给调用者本人。
    function mint(
        uint256 aggregationId,
        bytes32 leaf,
        bytes32[] calldata merklePath,
        uint256 leafCount,
        uint256 index,
        bytes32 deviceKeyHash,
        uint256 fromKwh,
        uint256 toKwh
    ) external {
        require(toKwh > fromKwh, "to must be > from");
        require(fromKwh == lastTo[deviceKeyHash], "from must continue from last");
        require(!usedAgg[aggregationId], "aggregation already used");

        // —— 真实 zkVerify 校验:这条聚合的 leaf 确实被 zkVerify 验证并聚合上 Base ——
        require(
            zkVerify.verifyProofAggregation(domainId, aggregationId, leaf, merklePath, leafCount, index),
            "zkVerify: proof not verified on Base"
        );

        usedAgg[aggregationId] = true;
        uint256 amount = toKwh - fromKwh;
        lastTo[deviceKeyHash] = toKwh;
        _mint(msg.sender, GEC, amount, "");
        emit Minted(msg.sender, deviceKeyHash, fromKwh, toKwh, amount, aggregationId, leaf);
    }

    // —— 链上通用徽章图(可互换额度,所有单位共用这一张)——
    function uri(uint256) public pure override returns (string memory) {
        string memory image = Base64.encode(bytes(_svg()));
        string memory json = Base64.encode(bytes(string(abi.encodePacked(
            '{"name":"Green Energy Credit",',
            '"description":"Fungible zkVerified green energy. 1 unit = 1 kWh. Splittable & tradeable.",',
            '"image":"data:image/svg+xml;base64,', image, '"}'
        ))));
        return string(abi.encodePacked("data:application/json;base64,", json));
    }

    function _svg() internal pure returns (string memory) {
        return string(abi.encodePacked(
            '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500" viewBox="0 0 500 500">',
              '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">',
                '<stop offset="0" stop-color="#0b3d2e"/><stop offset="1" stop-color="#0f1117"/>',
              '</linearGradient></defs>',
              '<rect width="500" height="500" rx="28" fill="url(#g)"/>',
              '<rect x="16" y="16" width="468" height="468" rx="22" fill="none" stroke="#3ddc84" stroke-opacity="0.5" stroke-width="2"/>',
              '<g stroke="#ffd24a" stroke-width="5" stroke-linecap="round">',
                '<line x1="250" y1="92" x2="250" y2="116"/><line x1="250" y1="244" x2="250" y2="268"/>',
                '<line x1="166" y1="180" x2="190" y2="180"/><line x1="310" y1="180" x2="334" y2="180"/>',
                '<line x1="190" y1="120" x2="206" y2="136"/><line x1="294" y1="224" x2="310" y2="240"/>',
                '<line x1="310" y1="120" x2="294" y2="136"/><line x1="206" y1="224" x2="190" y2="240"/>',
              '</g>',
              '<circle cx="250" cy="180" r="48" fill="#ffd24a"/>',
              '<text x="250" y="330" fill="#3ddc84" font-family="sans-serif" font-size="42" font-weight="bold" text-anchor="middle">',
              unicode"绿电额度", '</text>',
              '<text x="250" y="366" fill="#9aa3b2" font-family="sans-serif" font-size="19" text-anchor="middle">GREEN ENERGY CREDIT</text>',
              '<text x="250" y="414" fill="#e8eaed" font-family="sans-serif" font-size="22" text-anchor="middle">',
              unicode"1 单位 = 1 度 / 1 unit = 1 kWh", '</text>',
              '<text x="250" y="452" fill="#4aa3ff" font-family="sans-serif" font-size="16" text-anchor="middle">',
              unicode"✓ zkVerified · Base", '</text>',
            '</svg>'
        ));
    }

    // —— 管理 ——
    function setZkVerify(address _z) external onlyOwner { zkVerify = IZkVerifyAggregation(_z); }
    function setDomainId(uint256 _d) external onlyOwner { domainId = _d; }
}
