// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

contract MockVault {
    address public asset;
    uint256 public maxDepositAmount;
    mapping(address => uint256) public balanceOf;
    uint256 public totalSupply;

    constructor(address _asset) {
        asset = _asset;
        maxDepositAmount = type(uint256).max;
    }

    function maxDeposit(address) external view returns (uint256) {
        return maxDepositAmount;
    }

    function setMaxDeposit(uint256 _max) external {
        maxDepositAmount = _max;
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        require(assets <= maxDepositAmount, "Exceeds max deposit");
        
        IERC20(asset).transferFrom(msg.sender, address(this), assets);
        
        // 1:1 ratio for simplicity
        shares = assets;
        balanceOf[receiver] += shares;
        totalSupply += shares;
        
        return shares;
    }
}
