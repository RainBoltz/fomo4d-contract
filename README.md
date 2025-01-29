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

### 改進空間
- token 價格上升是基於「購買次數」，但「單次購買數量」沒有上限
- params 是寫死的，無法動態修改
- 目前沒有使用 `raw_reserve` 函式進行各種費用耗損預留，都是精算（所以有長時間遊戲下來耗損超出預期的風險）。應加上程式碼：
  ```func
  ;; functions from func stdlib (not presented on mainnet)
  () raw_reserve(int amount, int mode) impure asm "RAWRESERVE";
  int get_storage_fee(int workchain, int seconds, int bits, int cells) asm(cells bits seconds workchain) "GETSTORAGEFEE";
  int my_storage_due() asm "DUEPAYMENT";
  
  ;; constants from stdlib
  ;;; Creates an output action which would reserve exactly x nanograms (if y = 0).
  const int RESERVE_REGULAR = 0;
  ;;; Creates an output action which would reserve at most x nanograms (if y = 2).
  ;;; Bit +2 in y means that the external action does not fail if the specified amount cannot be reserved; instead, all remaining balance is reserved.
  const int RESERVE_AT_MOST = 2;
  ;;; in the case of action fail - bounce transaction. No effect if RESERVE_AT_MOST (+2) is used. TVM UPGRADE 2023-07. v3/documentation/tvm/changelog/tvm-upgrade-2023-07#sending-messages
  const int RESERVE_BOUNCE_ON_ACTION_FAIL = 16;
  
  () calculate_and_reserve_at_most_storage_fee(int balance, int msg_value, int workchain, int seconds, int bits, int cells) inline {
      int on_balance_before_msg = my_ton_balance - msg_value;
      int min_storage_fee = get_storage_fee(workchain, seconds, bits, cells); ;; can be hardcoded IF CODE OF THE CONTRACT WILL NOT BE UPDATED
      raw_reserve(max(on_balance_before_msg, min_storage_fee + my_storage_due()), RESERVE_AT_MOST);
  }
  ```

## Project structure

-   `contracts` - source code of all the smart contracts of the project and their dependencies.
-   `wrappers` - wrapper classes (implementing `Contract` from ton-core) for the contracts, including any [de]serialization primitives and compilation functions.
-   `tests` - tests for the contracts.
-   `scripts` - scripts used by the project, mainly the deployment scripts.

## How to use

### Add a new contract

`npx blueprint create ContractName` or `yarn blueprint create ContractName`
