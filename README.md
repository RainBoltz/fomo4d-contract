# fomo4d-contract
fomo3d on TON Blockchain

## How to Play

* 一般 fomo 玩法（15%給開發者、50%給最後買家、35%依據 token 購買量分配給所有參與者）
* 每次購買後倒數 1 小時
* 隨時間增加 token 價格 (階梯式，分成五階段)
* 若一小時內無人購買，則遊戲結束，玩家可以開始回收獎勵

## Project structure

-   `contracts` - source code of all the smart contracts of the project and their dependencies.
-   `wrappers` - wrapper classes (implementing `Contract` from ton-core) for the contracts, including any [de]serialization primitives and compilation functions.
-   `tests` - tests for the contracts.
-   `scripts` - scripts used by the project, mainly the deployment scripts.

## How to use

### Add a new contract

`npx blueprint create ContractName` or `yarn blueprint create ContractName`
