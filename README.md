# fomo4d-contract
fomo3d on TON Blockchain

## How to Play

### 詳細玩法：
- fomo3d，倒數24小時
- 買一次 token 可以增加遊戲時間10分鐘，倒數上限是24小時
- 每次購買token都會增價2% （0.08 TON 開始的話，購買 300 次會來到 30.42 TON）
- token可以上 DEX 交易（token 是除了burn之外都正常的 jetton）
- 最後購買者可以拿40%獎金池
- 其他人根據 token 持有量分配 50%獎金池（透過burn來領取，burn 越多拿越多）
- 開發者獲取剩下的 10% 獎金池

### 領獎勵規則：
- token 持有者只要 burn token 就能領獎勵（遊戲結束前 burn 會 revert）
- 贏家（最後買 token 的人）要直接對合約請求獎勵
- 遊戲結束一段時間之後，官方有權力沒收獎金（admin可以回收合約內所有資金），所以遊戲結束要記得領取

## Project structure

-   `contracts` - source code of all the smart contracts of the project and their dependencies.
-   `wrappers` - wrapper classes (implementing `Contract` from ton-core) for the contracts, including any [de]serialization primitives and compilation functions.
-   `tests` - tests for the contracts.
-   `scripts` - scripts used by the project, mainly the deployment scripts.

## How to use

### Add a new contract

`npx blueprint create ContractName` or `yarn blueprint create ContractName`
