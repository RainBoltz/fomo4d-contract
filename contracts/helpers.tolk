import "params.tolk"

// fomo4d
@inline
fun calculateTokenPrice(currentTime: int): int {
    if(currentTime > SOLD_THRESHOLD_4) {
        return TIME_4_PRICE;
    } else if(currentTime > SOLD_THRESHOLD_3) {
        return TIME_3_PRICE;
    } else if(currentTime > SOLD_THRESHOLD_2) {
        return TIME_2_PRICE;
    } else if(currentTime > SOLD_THRESHOLD_1) {
        return TIME_1_PRICE;
    } else {
        return TIME_0_PRICE;
    }
}

@inline
fun calculateTokenCost(tokenAmount: int): int {
    return calculateTokenPrice(now()) * tokenAmount;
}

@inline
fun calculateNormalUserReward(poolSize: int, tokenAmount: int): int {
    
}

// jetton
@inline
fun packJettonWalletData(balance: int, ownerAddress: slice, jettonMasterAddress: slice, jettonWalletCode: cell) {
    return beginCell()
            .storeCoins(balance)
            .storeSlice(ownerAddress)
            .storeSlice(jettonMasterAddress)
            .storeRef(jettonWalletCode)
           .endCell();
}

@inline
fun calculateJettonWalletStateInit(ownerAddress: slice, jettonMasterAddress: slice, jettonWalletCode: cell) {
    return beginCell()
          .storeUint(0, 2)
          .storeDict(jettonWalletCode)
          .storeDict(packJettonWalletData(0, ownerAddress, jettonMasterAddress, jettonWalletCode))
          .storeUint(0, 1)
         .endCell();
}

@inline
fun calculateJettonWalletAddress(stateInit: cell): slice {
    return beginCell().storeUint(4, 3)
                     .storeInt(0, 8)
                     .storeUint(cellHash(stateInit), 256)
                     .endCell()
                     .beginParse();
}

@inline
fun calculateUserJettonWalletAddress(ownerAddress: slice, jettonMasterAddress: slice, jettonWalletCode: cell) {
    return calculateJettonWalletAddress(calculateJettonWalletStateInit(ownerAddress, jettonMasterAddress, jettonWalletCode));
}

fun forceChain(addr: slice) {
    val (wc, _) = parseStandardAddress(addr);
    assert(wc == 0, 333);
}