// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/GreenEnergyCredit.sol";
import "../src/GreenEnergyMarketplace.sol";

// 部署到 Base Sepolia:绿电额度合约(接真实 zkVerify 验证器)+ 交易市场。无 Mock。
//   ZKVERIFY_VERIFIER = 0x0807C544D38aE7729f8798388d89Be6502A1e8A8 (Base Sepolia)
//   DOMAIN_ID = 2 (Base)
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address verifier = vm.envAddress("ZKVERIFY_VERIFIER");
        uint256 domainId = vm.envUint("DOMAIN_ID");

        vm.startBroadcast(pk);
        GreenEnergyCredit credit = new GreenEnergyCredit(verifier, domainId);
        GreenEnergyMarketplace market = new GreenEnergyMarketplace(address(credit));
        vm.stopBroadcast();

        console.log("zkVerify verifier  :", verifier);
        console.log("domainId           :", domainId);
        console.log("GreenEnergyCredit  :", address(credit));   // 代币(绿电额度)
        console.log("Marketplace        :", address(market));   // 交易市场
    }
}
