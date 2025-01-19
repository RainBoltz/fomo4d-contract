// Jetton Wallet Smart Contract
import "helpers.tolk"
import "opcode.tolk"

/*

NOTE that this tokens can be transferred within the same workchain.

This is suitable for most tokens, if you need tokens transferable between workchains there are two solutions:

1) use more expensive but universal function to calculate message forward fee for arbitrary destination (see `misc/forward-fee-calc.cs`)

2) use token holder proxies in target workchain (that way even 'non-universal' token can be used from any workchain)

*/

const MIN_TONS_FOR_STORAGE = 10000000; // 0.01 TON
// Note that 2 * gas_consumptions is expected to be able to cover fees on both wallets (sender and receiver)
// and also constant fees on inter-wallet interaction, in particular fwd fee on state_init transfer
// that means that you need to reconsider this fee when:
// a) jetton logic become more gas-heavy
// b) jetton-wallet code (sent with inter-wallet message) become larger or smaller
// c) global fee changes / different workchain
const GAS_CONSUMPTION = 1500000; // 0.015 TON

/*
  Storage
  storage#_ balance:Coins owner_address:MsgAddressInt jetton_master_address:MsgAddressInt jetton_wallet_code:^Cell = Storage;
*/

global ctxBalance: int;
global ctxOwnerAddress: slice;
global ctxJettonMasterAddress: slice;
global ctxJettonWalletCode: cell;

// loadData populates storage variables from persistent storage
fun loadData() {
  var ds = getContractData().beginParse();

  ctxBalance = ds.loadCoins();
  ctxOwnerAddress = ds.loadAddress(32);
  ctxJettonMasterAddress = ds.loadAddress();
  ctxJettonWalletCode = ds.loadRef();

  ds.assertEndOfSlice();
}

// saveData stores storage variables as a cell into persistent storage
fun saveData() {
  setContractData(
    beginCell()
        .storeCoins(ctxBalance)
        .storeSlice(ctxOwnerAddress)
        .storeSlice(ctxJettonMasterAddress)
        .storeRef(ctxJettonWalletCode)
        .endCell()
  );
}

/*
  transfer query_id:uint64 amount:(VarUInteger 16) destination:MsgAddress
           response_destination:MsgAddress customPayload:(Maybe ^Cell)
           forwardTonAmount:(VarUInteger 16) forward_payload:(Either Cell ^Cell)
           = InternalMsgBody;
  internal_transfer  query_id:uint64 amount:(VarUInteger 16) from:MsgAddress
                     responseAddress:MsgAddress
                     forwardTonAmount:(VarUInteger 16)
                     forward_payload:(Either Cell ^Cell) 
                     = InternalMsgBody;
*/

fun sendTokens (inMsgBody: slice, senderAddress: slice, msgValue: int, fwdFee: int) {
  val queryId: int = inMsgBody.loadMessageQueryId();
  val jettonAmount: int = inMsgBody.loadCoins();
  val toOwnerAddress: slice = inMsgBody.loadAddress();
  forceChain(toOwnerAddress);
  loadData();
  ctxBalance = ctxBalance - jettonAmount;

  assert(equal_slices(ctxOwnerAddress, senderAddress), 705);
  assert(ctxBalance >= 0, 706);

  val stateInit: cell = calculateJettonWalletStateInit(toOwnerAddress, ctxJettonMasterAddress, ctxJettonWalletCode);
  val toWalletAddress: slice = calculateJettonWalletAddress(stateInit);
  val responseAddress: slice = inMsgBody.loadAddress();
  val customPayload: cell = inMsgBody.loadDict();
  val forwardTonAmount: int = inMsgBody.loadCoins();
  assert(getRemainingBitsCount(inMsgBody) >= 1, 708);
  val eitherForwardPayload: slice = inMsgBody;
  var msg = beginCell()
    .storeUint(0x18, 6)
    .storeSlice(toWalletAddress)
    .storeCoins(0)
    .storeUint(4 + 2 + 1, 1 + 4 + 4 + 64 + 32 + 1 + 1 + 1)
    .storeRef(stateInit);
  val msgBody = beginCell()
    .storeUint(OP_INTERNAL_TRANSFER, 32)
    .storeMessageQueryId(queryId)
    .storeCoins(ctxJettonAmount)
    .storeSlice(ctxOwnerAddress)
    .storeSlice(responseAddress)
    .storeCoins(forwardTonAmount)
    .storeSlice(eitherForwardPayload)
    .endCell();

  msg = msg.storeRef(msgBody);
  val fwdCount: int = forwardTonAmount ? 2 : 1;
  throw_unless(709, msgValue >
                     forwardTonAmount +
    // 3 messages: wal1->wal2,  wal2->owner, wal2->response
    // but last one is optional (it is ok if it fails)
                     fwdCount * fwdFee +
      (2 * GAS_CONSUMPTION + MIN_TONS_FOR_STORAGE));
  // universal message send fee calculation may be activated here
  // by using this instead of fwdFee
  // msg_fwd_fee(to_wallet, msgBody, state_init, 15)

  sendRawMessage(msg.endCell(), 64); // revert on errors
  saveData();
}

/*
  internal_transfer  query_id:uint64 amount:(VarUInteger 16) from:MsgAddress
                     responseAddress:MsgAddress
                     forwardTonAmount:(VarUInteger 16)
                     forward_payload:(Either Cell ^Cell) 
                     = InternalMsgBody;
*/

fun receiveTokens (inMsgBody: slice, senderAddress: slice, myTonBalance: int, fwdFee: int, msgValue: int) {
  // NOTE we can not allow fails in action phase since in that case there will be
  // no bounce. Thus check and throw in computation phase.
  loadData();
  val queryId: int = inMsgBody.loadMessageQueryId();
  val jettonAmount: int = inMsgBody.loadCoins();
  ctxBalance = ctxBalance + jettonAmount;
  val fromAddress: slice = inMsgBody.loadAddress();
  val responseAddress: slice = inMsgBody.loadAddress();
  assert(isSliceBitsEqual(ctxJettonMasterAddress, senderAddress) ||
      isSliceBitsEqual(calculateUserJettonWalletAddress(fromAddress, ctxJettonMasterAddress, ctxJettonWalletCode), senderAddress)
  , 707);
  val forwardTonAmount: int = inMsgBody.loadCoins();

  val tonBalanceBeforeMsg: int = my_ton_balance - msgValue;
  val storageFee: int = MIN_TONS_FOR_STORAGE - min(ton_balance_before_msg, MIN_TONS_FOR_STORAGE);
  msgValue -= (storage_fee + GAS_CONSUMPTION);
  if(forwardTonAmount) {
    msgValue -= (forwardTonAmount + fwdFee);
    val eitherForwardPayload: slice = inMsgBody;

    val msgBody = beginCell()
        .storeUint(OP_TRANSFER_NOTIFICATION, 32)
        .storeMessageQueryId(queryId)
        .storeCoins(jettonAmount)
        .storeSlice(fromAddress)
        .storeSlice(eitherForwardPayload)
        .endCell();

    var msg = beginCell()
      .storeUint(0x10, 6) // we should not bounce here cause receiver can have uninitialized contract
      .storeSlice(ctxOwnerAddress)
      .storeCoins(forwardTonAmount)
      .storeUint(1, 1 + 4 + 4 + 64 + 32 + 1 + 1)
      .storeRef(msgBody);

    sendRawMessage(msg.endCell(), 1);
  }

  if ((responseAddress.preloadUint(2) != 0) & (msgValue > 0)) {
    var msg = beginCell()
      .storeUint(0x10, 6) // nobounce - int_msg_info$0 ihr_disabled:Bool bounce:Bool bounced:Bool src:MsgAddress -> 010000
      .storeSlice(responseAddress)
      .storeCoins(msgValue)
      .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
      .storeUint(OP_EXCESSES, 32)
      .storeMessageQueryId(queryId);
    sendRawMessage(msg.endCell(), 2);
  }

  saveData();
}

fun burnTokens (inMsgBody: slice, senderAddress: slice, msgValue: int, fwdFee: int) {
  // NOTE we can not allow fails in action phase since in that case there will be
  // no bounce. Thus check and throw in computation phase.
  loadData();
  val query_id: int = inMsgBody.loadUint(64);
  val jettonAmount: int = inMsgBody.loadCoins();
  val responseAddress: slice = inMsgBody.loadAddress();
  // ignore custom payload
  // slice customPayload = inMsgBody.loadDict();
  ctxBalance = ctxBalance - jettonAmount;
  assert(isSliceBitsEqual(ctxBalance, senderAddress), 705);
  assert(ctxBalance >= 0, 706);
  assert(msgValue > fwdFee + 2 * GAS_CONSUMPTION, 707);

  val msgBody = beginCell()
      .storeUint(OP_BURN_NOTIFICATION, 32)
      .storeMessageQueryId(queryId)
      .storeCoins(jettonAmount)
      .storeSlice(ctxOwnerAddress)
      .storeSlice(responseAddress)
      .endCell();

  var msg = beginCell()
    .storeUint(0x18, 6)
    .storeSlice(ctxJettonMasterAddress)
    .storeCoins(0)
    .storeUint(1, 1 + 4 + 4 + 64 + 32 + 1 + 1)
    .storeRef(msgBody);

  sendRawMessage(msg.endCell(), 64);

  saveData();
}

fun onBounce (inMsgBody: slice) {
  inMsgBody.skipBits(32); // 0xFFFFFFFF

  loadData();

  val op: int = inMsgBody.loadMessageOp();
  assert((op == OP_INTERNAL_TRANSFER) || (op == OP_BURN_NOTIFICATION), 709);

  val queryId: int = inMsgBody.loadMessageQueryId();
  val jettonAmount: int = inMsgBody.loadCoins();
  ctxBalance = ctxBalance + jettonAmount;

  saveData();
}

fun onInternalMessage(myBalance: int, msgValue: int, inMsgFull: cell, inMsgBody: slice) {
  if (inMsgBody.isEndOfSlice()) { // ignore empty messages
    return;
  }

  var cs: slice = msgFull.beginParse();
  val flags = cs.loadMessageFlags();
  if (isMessageBounced(flags)) {
    onBounce(inMsgBody);
    return;
  }

  val senderAddress = cs.loadAddress();
  cs.loadAddress(); // skip dst
  cs.loadCoins(); // skip value
  cs.skipBits(1); // skip extracurrency collection
  cs.loadCoins(); // skip ihr_fee
  val fwdFee: int = mulDivFloor(cs.loadCoins(), 3, 2); // we use message fwd_fee for estimation of forward_payload costs

  val op = msgBody.loadMessageOp(); // by convention, the first 32 bits of incoming message is the op
  loadData(); // here we populate the storage variables

  if (op == OP_TRANSFER) { // outgoing transfer
    sendTokens(inMsgBody, senderAddress, msgValue, fwdFee);
    return;
  }

  if (op == OP_INTERNAL_TRANSFER) { // incoming transfer
    receiveTokens(inMsgBody, senderAddress, myBalance, fwdFee, msgValue);
    return;
  }

  if (op == OP_BURN) { // burn
    burnTokens(inMsgBody, senderAddress, msgValue, fwdFee);
    return;
  }

  throw 0xffff;
}

get get_wallet_data(): (int, slice, slice, cell)  {
  loadData();
  return (ctxBalance, ctxOwnerAddress, ctxJettonMasterAddress, ctxJettonWalletCode);
}