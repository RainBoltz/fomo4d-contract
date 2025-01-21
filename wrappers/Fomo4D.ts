import { Address, beginCell, Cell, Contract, contractAddress, ContractProvider, Sender, SendMode, toNano } from '@ton/core';
import { parseExcessReturnOptions, parseNotifyOptions, SendTransferOptions } from './common/types';
import { storeJettonMintMessage } from './jetton/mint-message';
import { OP_CLAIM, OP_SYSTEM_PAUSE, OP_SYSTEM_RESUME } from './common/opcodes';


export type Fomo4dConfig = {
    id: number;
    startTime: number;
    rewardPoolBalance: bigint;
    lastBuyTime: number;
    lastBuyerAddress: Address;
    lastBuyerClaimed: boolean;
    adminClaimed: boolean;
    paused: boolean;
    totalSupply: bigint;
    adminAddress: Address;
    content: Cell;
    jettonWalletCode: Cell;
};

export function fomo4DConfigToCell(config: Fomo4dConfig): Cell {
    return beginCell()
        .storeUint(config.id, 32)
        .storeUint(config.startTime, 32)
        .storeCoins(config.rewardPoolBalance)
        .storeRef(
            beginCell()
                .storeUint(config.lastBuyTime, 32)
                .storeAddress(config.lastBuyerAddress)
                .storeBit(config.lastBuyerClaimed)
                .endCell()
        )
        .storeBit(config.adminClaimed)
        .storeBit(config.paused)
        .storeCoins(config.totalSupply)
        .storeAddress(config.adminAddress)
        .storeRef(config.content)
        .storeRef(config.jettonWalletCode)
        .endCell();
}

export class Fomo4d implements Contract {
    constructor(readonly address: Address, readonly init?: { code: Cell; data: Cell }) { }

    static createFromAddress(address: Address) {
        return new Fomo4d(address);
    }

    static createFromConfig(config: Fomo4dConfig, code: Cell, workchain = 0) {
        const data = fomo4DConfigToCell(config);
        const init = { code, data };
        return new Fomo4d(contractAddress(workchain, init), init);
    }

    async sendDeploy(provider: ContractProvider, via: Sender, value: bigint) {
        await provider.internal(via, {
            value: value ?? toNano('0.05'),
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            bounce: true,
        });
    }

    async sendBuy(provider: ContractProvider, sender: Sender, recipient: Address, amount: bigint, options?: SendTransferOptions & {
        value?: bigint,
        queryId?: bigint
    }) {
        const notification = parseNotifyOptions(options?.notify);
        const excessReturn = parseExcessReturnOptions(options?.returnExcess, sender);

        await provider.internal(sender, {
            value: options?.value ?? toNano('0.05'),
            bounce: true,
            body: beginCell().store(storeJettonMintMessage({
                queryId: options?.queryId ?? 0n,
                amount: amount,
                from: this.address,
                to: recipient,
                responseAddress: excessReturn?.address ?? null,
                forwardPayload: notification?.payload ?? null,
                forwardTonAmount: notification?.amount ?? 0n,
                walletForwardValue: (notification?.amount ?? 0n) + (excessReturn ? toNano('0.01') : 0n) + toNano(0.02),
            })).endCell(),
        })
    }

    async sendClaim(provider: ContractProvider, sender: Sender, options?: {
        value?: bigint,
        queryId?: bigint
    }) {
        await provider.internal(sender, {
            value: options?.value ?? toNano('0.1'),
            bounce: true,
            body: beginCell()
                .storeUint(OP_CLAIM, 32)
                .storeUint(options?.queryId ?? 0n, 64)
                .endCell(),
        })
    }

    async sendPause(provider: ContractProvider, sender: Sender) {
        await provider.internal(sender, {
            value: toNano('0.01'),
            bounce: true,
            body: beginCell()
                .storeUint(OP_SYSTEM_PAUSE, 32)
                .storeUint(0, 64)
                .endCell(),
        })
    }

    async sendResume(provider: ContractProvider, sender: Sender) {
        await provider.internal(sender, {
            value: toNano('0.01'),
            bounce: true,
            body: beginCell()
                .storeUint(OP_SYSTEM_RESUME, 32)
                .storeUint(0, 64)
                .endCell(),
        })
    }

    async getContractData(provider: ContractProvider) {
        const result = await provider.get('get_contract_data', []);
        // read (int, int, int, int, slice, int, int, int, int, slice, cell, cell)
        // represent (ctxId, ctxStartTime, ctxRewardPoolBalance, ctxLastBuyTime, ctxLastBuyerAddress, ctxLastBuyerClaimed, ctxAdminClaimed, ctxPaused, ctxTotalSupply, ctxAdminAddress, ctxContent, ctxJettonWalletCode);

        const id = result.stack.readNumber();
        const startTime = result.stack.readNumber();
        const rewardPoolBalance = result.stack.readBigNumber();
        const lastBuyTime = result.stack.readNumber();
        const lastBuyerAddress = result.stack.readAddress();
        const lastBuyerClaimed = result.stack.readBoolean();
        const adminClaimed = result.stack.readBoolean();
        const paused = result.stack.readBoolean();
        const totalSupply = result.stack.readBigNumber();
        const adminAddress = result.stack.readAddress();
        const content = result.stack.readCell();
        const jettonWalletCode = result.stack.readCell();

        return {
            id,
            startTime,
            rewardPoolBalance,
            lastBuyTime,
            lastBuyerAddress,
            lastBuyerClaimed,
            adminClaimed,
            paused,
            totalSupply,
            adminAddress,
            content,
            jettonWalletCode,
        };
    }

    async getBalance(provider: ContractProvider): Promise<bigint> {
        const result = await provider.get('balance', []);
        // represent int

        return result.stack.readBigNumber();
    }

    async getWalletAddress(provider: ContractProvider, address: Address): Promise<Address> {
        const result = await provider.get('get_wallet_address', [{ type: 'slice', cell: beginCell().storeAddress(address).endCell() }]);
        // represent address:slice

        return result.stack.readAddress();
    }

    async getJettonData(provider: ContractProvider) {
        const result = await provider.get('get_jetton_data', []);
        // read (int, int, slice, cell, cell)
        // represent (ctxTotalSupply, -1, ctxAdminAddress, ctxContent, ctxJettonWalletCode);

        const totalSupply = result.stack.readBigNumber();
        const mintable = result.stack.readBoolean();
        const adminAddress = result.stack.readAddress();
        const content = result.stack.readCell();
        const jettonWalletCode = result.stack.readCell();

        return {
            totalSupply,
            mintable,
            adminAddress,
            content,
            jettonWalletCode,
        };
    }

    async getParams(provider: ContractProvider) {
        const result = await provider.get('get_params', []);

        const PHASE_0_PRICE = result.stack.readBigNumber();
        const TIME_THRESHOLD_1 = result.stack.readNumber();
        const PHASE_1_PRICE = result.stack.readBigNumber();
        const TIME_THRESHOLD_2 = result.stack.readNumber();
        const PHASE_2_PRICE = result.stack.readBigNumber();
        const TIME_THRESHOLD_3 = result.stack.readNumber();
        const PHASE_3_PRICE = result.stack.readBigNumber();
        const TIME_THRESHOLD_4 = result.stack.readNumber();
        const PHASE_4_PRICE = result.stack.readBigNumber();
        const DURATION_UNTIL_END = result.stack.readNumber();
        const DEV_PERCENTAGE = result.stack.readBigNumber();
        const LAST_BUYER_PERCENTAGE = result.stack.readBigNumber();
        const ALL_OTHERS_PERCENTAGE = result.stack.readBigNumber();
        const RESERVE_VALUE = result.stack.readBigNumber();

        return {
            PHASE_0_PRICE, TIME_THRESHOLD_1, PHASE_1_PRICE, TIME_THRESHOLD_2, PHASE_2_PRICE,
            TIME_THRESHOLD_3, PHASE_3_PRICE, TIME_THRESHOLD_4, PHASE_4_PRICE,
            DURATION_UNTIL_END, DEV_PERCENTAGE, LAST_BUYER_PERCENTAGE, ALL_OTHERS_PERCENTAGE, RESERVE_VALUE
        }
    }

    async getCurrentTokenPrice(provider: ContractProvider): Promise<bigint> {
        const result = await provider.get('get_current_token_price', []);

        return result.stack.readBigNumber();
    }
}
