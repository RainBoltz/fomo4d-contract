import "params.tolk"
import "opcode.tolk"
import "errcode.tolk"
import "helpers.tolk"

// storage scheme
// storage#_ id:uint32 start_time:uint32 reward_pool_balance:Coins last_info:^LastInfo
//              paused:Bool total_supply:Coins admin_address:MsgAddress content:^Cell jetton_wallet_code:^Cell = Storage;
// last_info#_ last_buy_time:uint32 last_buyer_address:MsgAddress last_buyer_claimed:Bool = LastInfo;

global ctxId: int;
global ctxStartTime: int;
global ctxRewardPoolBalance: int;
global ctxLastBuyTime: int;
global ctxLastBuyerAddress: slice;
global ctxLastBuyerClaimed: int;
global ctxAdminClaimed: int;
global ctxPaused: int;
global ctxTotalSupply: int;
global ctxAdminAddress: slice;
global ctxContent: cell;
global ctxJettonWalletCode: cell;

// loadData populates storage variables from persistent storage
fun loadData() {
    var ds = getContractData().beginParse();

    ctxId = ds.loadUint(32);
    ctxStartTime = ds.loadUint(32);
    ctxRewardPoolBalance = ds.loadCoins();

    var ds2 = ds.loadRef().beginParse();
    ctxLastBuyTime = ds2.loadUint(32);
    ctxLastBuyerAddress = ds2.loadAddress();
    ctxLastBuyerClaimed = ds2.loadBool();
    ds2.assertEndOfSlice();

    ctxAdminClaimed = ds.loadBool();
    ctxPaused = ds.loadBool();
    ctxTotalSupply = ds.loadCoins();
    ctxAdminAddress = ds.loadAddress();
    ctxContent = ds.loadRef();
    ctxJettonWalletCode = ds.loadRef();

    ds.assertEndOfSlice();
}

// saveData stores storage variables as a cell into persistent storage
fun saveData() {
    setContractData(
        beginCell()
            .storeUint(ctxId, 32)
            .storeUint(ctxStartTime, 32)
            .storeCoins(ctxRewardPoolBalance)
            .storeRef(
            beginCell()
                        .storeUint(ctxLastBuyTime, 32)
                        .storeSlice(ctxLastBuyerAddress)
                        .storeBool(ctxLastBuyerClaimed)
                        .endCell()
        )
            .storeBool(ctxAdminClaimed)
            .storeBool(ctxPaused)
            .storeCoins(ctxTotalSupply)
            .storeSlice(ctxAdminAddress)
            .storeRef(ctxContent)
            .storeRef(ctxJettonWalletCode)
            .endCell()
    );
}

fun mintTokens(toAddress: slice, amount: int, masterMsg: cell) {
    val stateInit: cell = calculateJettonWalletStateInit(toAddress, getMyAddress(), ctxJettonWalletCode);
    val toWalletAddress: slice = calculateJettonWalletAddress(stateInit);
    val msg = beginCell()
            .storeUint(0x18, 6)
            .storeSlice(toWalletAddress)
            .storeCoins(amount)
            .storeUint(4 + 2 + 1, 1 + 4 + 4 + 64 + 32 + 1 + 1 + 1)
            .storeRef(stateInit)
            .storeRef(masterMsg)
            .endCell();

    sendRawMessage(msg, SEND_MODE_PAY_FEES_SEPARATELY); // pay transfer fees separately, revert on errors
}

// onInternalMessage is the main entrypoint; it's called when a contract receives an internal message from other contracts
fun onInternalMessage(myBalance: int, msgValue: int, msgFull: cell, msgBody: slice) {
    if (msgBody.isEndOfSlice()) { // ignore all empty messages
        return;
    }

    var cs: slice = msgFull.beginParse();
    val flags = cs.loadMessageFlags();
    if (isMessageBounced(flags)) { // ignore all bounced messages
        return;
    }

    val senderAddress = cs.loadAddress();
    cs.loadAddress(); // skip dst
    cs.loadCoins(); // skip value
    cs.skipBits(1); // skip extracurrency collection
    cs.loadCoins(); // skip ihr_fee
    val fwdFee: int = mulDivFloor(cs.loadCoins(), 3, 2); // we use message fwd_fee for estimation of forward_payload costs

    val op: int = msgBody.loadMessageOp(); // by convention, the first 32 bits of incoming message is the op
    val queryId: int = msgBody.loadMessageQueryId(); // also by convention, the next 64 bits contain the "query id", although this is not always the case

    loadData(); // here we populate the storage variables
    val currentTime: int = now();

    if (op == OP_BUY) {
        // check if the game is started
        assert(currentTime >= ctxStartTime, ERR_NOT_STARTED);
        
        // check if the game is paused
        assert(!ctxPaused, ERR_PAUSED);

        // check if the game is ended
        assert(currentTime < ctxLastBuyTime + DURATION_UNTIL_END, ERR_GAME_ENDED);

        val toAddress: slice = msgBody.loadAddress();
        assert(isSliceBitsEqual(senderAddress, toAddress), ERR_UNAUTHORIZED); // you can only buy for yourself

        val amount: int = msgBody.loadCoins();
        val masterMsg: cell = msgBody.loadRef();
        var masterMsgCs: slice = masterMsg.beginParse();
        masterMsgCs.skipBits(32 + 64); // op + query_id
        val tokenAmount: int = masterMsgCs.loadCoins();
        val tokenCost: int = calculateTokenCost(tokenAmount, currentTime, ctxStartTime);

        // buyer should cover all fees: jetton_wallet + fwd_fee + gas_consumption
        val leastPayValue: int = amount + fwdFee + MIN_GAS_CONSUMPTION + tokenCost;
        // // debugPrintString("amount");
        // // debugPrint(amount);
        // // debugPrintString("fwdFee");
        // // debugPrint(fwdFee);
        // // debugPrintString("MIN_GAS_CONSUMPTION");
        // // debugPrint(MIN_GAS_CONSUMPTION);
        // // debugPrintString("tokenCost");
        // // debugPrint(tokenCost);
        // // debugPrintString("leastPayValue");
        // // debugPrint(leastPayValue);
        // // debugPrintString("msgValue");
        // // debugPrint(msgValue);
        assert(msgValue >= leastPayValue, ERR_VALUE_NOT_ENOUGH);

        ctxRewardPoolBalance = ctxRewardPoolBalance + tokenCost;
        ctxTotalSupply = ctxTotalSupply + tokenAmount;
        ctxLastBuyTime = currentTime;
        ctxLastBuyerAddress = senderAddress;
        mintTokens(toAddress, amount, masterMsg);

        saveData();
        return;
    }

    if (op == OP_CLAIM) { // actually this is burn tokens
        // check if the game is ended
        assert(currentTime >= ctxLastBuyTime + DURATION_UNTIL_END, ERR_GAME_NOT_ENDED);

        // if admin has not claimed, first claimer will claim for admin :p
        if(!ctxAdminClaimed) {
            ctxAdminClaimed = TRUE;
            saveData();

            // calculate reward
            val otherRewards: int = mulDivCeil(ctxRewardPoolBalance, LAST_BUYER_PERCENTAGE + ALL_OTHERS_PERCENTAGE, 100);
            val rewards: int = getMyOriginalBalance() - otherRewards - RESERVE_VALUE;

            // debugPrintString("[admin_claim]");
            // debugPrintString("ctxRewardPoolBalance");
            // debugPrint(ctxRewardPoolBalance);
            // debugPrintString("otherRewards");
            // debugPrint(otherRewards);
            // debugPrintString("my balance");
            // debugPrint(getMyOriginalBalance());
            // debugPrintString("rewards");
            // debugPrint(rewards);

            var msg = beginCell()
                        .storeUint(0x10, 6) // nobounce - int_msg_info$0 ihr_disabled:Bool bounce:Bool bounced:Bool src:MsgAddress -> 011000
                        .storeSlice(ctxAdminAddress)
                        .storeCoins(rewards)
                        .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
                        .storeMessageOp(OP_REWARD)
                        .storeMessageQueryId(queryId);
            sendRawMessage(msg.endCell(), SEND_MODE_IGNORE_ERRORS);
        }

        // if this is the last buyer
        if(!ctxLastBuyerClaimed && isSliceBitsEqual(senderAddress, ctxLastBuyerAddress)) {
            ctxLastBuyerClaimed = TRUE;
            saveData();

            // debugPrintString("[last_buyer_claimed]");
            // debugPrintString("my balance");
            // debugPrint(getMyOriginalBalance());

            // calculate reward
            val rewards: int = mulDivFloor(ctxRewardPoolBalance, LAST_BUYER_PERCENTAGE, 100);
            var msg = beginCell()
                        .storeUint(0x10, 6) // nobounce - int_msg_info$0 ihr_disabled:Bool bounce:Bool bounced:Bool src:MsgAddress -> 011000
                        .storeSlice(ctxLastBuyerAddress)
                        .storeCoins(rewards)
                        .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
                        .storeMessageOp(OP_REWARD)
                        .storeMessageQueryId(queryId);
            sendRawMessage(msg.endCell(), SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
            
            // debugPrintString("ctxRewardPoolBalance");
            // debugPrint(ctxRewardPoolBalance);
            // debugPrintString("rewards");
            // debugPrint(rewards);
        
            return;
        }
        
        val jettonAmount: int = msgBody.loadCoins();
        val fromAddress: slice = msgBody.loadAddress();

        assert(isSliceBitsEqual(calculateUserJettonWalletAddress(fromAddress, getMyAddress(), ctxJettonWalletCode), senderAddress), ERR_UNAUTHORIZED);
        
        // calculate reward
        val distributableRewards: int = mulDivFloor(ctxRewardPoolBalance, ALL_OTHERS_PERCENTAGE, 100);
        val rewards = mulDivFloor(distributableRewards, jettonAmount, ctxTotalSupply);
        // debugPrintString("ctxRewardPoolBalance");
        // debugPrint(ctxRewardPoolBalance);
        // debugPrintString("distributableRewards");
        // debugPrint(distributableRewards);
        // debugPrintString("jettonAmount");
        // debugPrint(jettonAmount);
        // debugPrintString("ctxTotalSupply");
        // debugPrint(ctxTotalSupply);
        // debugPrintString("rewards");
        // debugPrint(rewards);
        // debugPrintString("my balance");
        // debugPrint(getMyOriginalBalance());

        val responseAddress = msgBody.loadAddress();
        if (responseAddress.preloadUint(2) != 0) { // maybe there are dumb dumbs that doesn't want reward
            var msg = beginCell()
                    .storeUint(0x10, 6) // nobounce - int_msg_info$0 ihr_disabled:Bool bounce:Bool bounced:Bool src:MsgAddress -> 011000
                    .storeSlice(responseAddress)
                    .storeCoins(rewards)
                    .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
                    .storeMessageOp(OP_REWARD)
                    .storeMessageQueryId(queryId);
            sendRawMessage(msg.endCell(), SEND_MODE_IGNORE_ERRORS + SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
        }
        return;
    }

    // admin commands
    if (op == OP_CHANGE_ADMIN) { // change admin
        // only admin can change admin
        assert(isSliceBitsEqual(senderAddress, ctxAdminAddress), ERR_UNAUTHORIZED);
        ctxAdminAddress = msgBody.loadAddress();
        saveData();
        return;
    }

    if (op == OP_SYSTEM_PAUSE) { // pause system
        // only admin can pause
        assert(isSliceBitsEqual(senderAddress, ctxAdminAddress), ERR_UNAUTHORIZED);
        ctxPaused = TRUE;
        saveData();
        var msg = beginCell()
                .storeUint(0x10, 6) // nobounce - int_msg_info$0 ihr_disabled:Bool bounce:Bool bounced:Bool src:MsgAddress -> 011000
                .storeSlice(senderAddress)
                .storeCoins(0)
                .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
                .storeMessageOp(OP_EXCESSES)
                .storeMessageQueryId(queryId);
        sendRawMessage(msg.endCell(), SEND_MODE_IGNORE_ERRORS + SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
        return;
    }

    if (op == OP_SYSTEM_RESUME) { // resume system
        // only admin can resume
        assert(isSliceBitsEqual(senderAddress, ctxAdminAddress), ERR_UNAUTHORIZED);
        ctxPaused = FALSE;
        saveData();
        var msg = beginCell()
                .storeUint(0x10, 6) // nobounce - int_msg_info$0 ihr_disabled:Bool bounce:Bool bounced:Bool src:MsgAddress -> 011000
                .storeSlice(senderAddress)
                .storeCoins(0)
                .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
                .storeMessageOp(OP_EXCESSES)
                .storeMessageQueryId(queryId);
        sendRawMessage(msg.endCell(), SEND_MODE_IGNORE_ERRORS + SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
        return;
    }

    throw 0xffff; // if the message contains an op that is not known to this contract, we throw
}

// get methods are a means to conveniently read contract data using, for example, HTTP APIs
// note that unlike in many other smart contract VMs, get methods cannot be called by other contracts

get get_contract_data(): (int, int, int, int, slice, int, int, int, int, slice, cell, cell) {
    loadData();
    return (ctxId, ctxStartTime, ctxRewardPoolBalance, ctxLastBuyTime, ctxLastBuyerAddress, ctxLastBuyerClaimed, ctxAdminClaimed, ctxPaused, ctxTotalSupply, ctxAdminAddress, ctxContent, ctxJettonWalletCode);
}

get get_params(): (int, int, int, int, int, int, int, int, int, int, int, int, int, int) {
    return (
        PHASE_0_PRICE, TIME_THRESHOLD_1, PHASE_1_PRICE, TIME_THRESHOLD_2, PHASE_2_PRICE,
        TIME_THRESHOLD_3, PHASE_3_PRICE, TIME_THRESHOLD_4, PHASE_4_PRICE,
        DURATION_UNTIL_END, DEV_PERCENTAGE, LAST_BUYER_PERCENTAGE, ALL_OTHERS_PERCENTAGE, RESERVE_VALUE
    );
}

get get_current_token_price(): int {
    loadData();
    val timeDelta: int = now() - ctxStartTime;
    if (timeDelta >= TIME_THRESHOLD_4) {
        return PHASE_4_PRICE;
    } else if (timeDelta >= TIME_THRESHOLD_3) {
        return PHASE_3_PRICE;
    } else if (timeDelta >= TIME_THRESHOLD_2) {
        return PHASE_2_PRICE;
    } else if (timeDelta >= TIME_THRESHOLD_1) {
        return PHASE_1_PRICE;
    } else {
        return PHASE_0_PRICE;
    }
}

get balance(): int {
    return getMyOriginalBalance();
}

get get_wallet_address(ownerAddress: slice) {
    loadData();
    return calculateUserJettonWalletAddress(ownerAddress, getMyAddress(), ctxJettonWalletCode);
}

get get_jetton_data(): (int, int, slice, cell, cell) {
    loadData();
    val mintable = now() < ctxLastBuyTime + DURATION_UNTIL_END;
    return (ctxTotalSupply, mintable, ctxAdminAddress, ctxContent, ctxJettonWalletCode);
}