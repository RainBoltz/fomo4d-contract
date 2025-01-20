import { Blockchain, SandboxContract, TreasuryContract, BlockchainSnapshot, Verbosity } from '@ton/sandbox';
import { Cell, toNano, Address } from '@ton/core';
import { Fomo4d } from '../wrappers/Fomo4d';
import '@ton/test-utils';
import { compile } from '@ton/blueprint';
import { ERR_PAUSED } from '../wrappers/common/errcodes';
import { JettonWallet } from '../wrappers/JettonWallet';

const constants = {
    PHASE_0_PRICE: 10000000n, // 0.01 TON
    TIME_THRESHOLD_1: 60 * 60 * 1, // after 1 hr
    PHASE_1_PRICE: 50000000n, // 0.05 TON
    TIME_THRESHOLD_2: 60 * 60 * 12, // after 12 hrs
    PHASE_2_PRICE: 100000000n, // 0.1 TON
    TIME_THRESHOLD_3: 60 * 60 * 24 * 1, // after 24 hrs
    PHASE_3_PRICE: 500000000n, // 0.5 TON
    TIME_THRESHOLD_4: 60 * 60 * 24 * 3, // after 3 days
    PHASE_4_PRICE: 1000000000n, // 1 TON
}

const _DEBUG_MODE = false;

describe('Fomo4d', () => {
    let code: Cell;
    let walletCode: Cell;
    let blockchain: Blockchain;
    let deployer: SandboxContract<TreasuryContract>;
    let fomo4d: SandboxContract<Fomo4d>;
    let blockchainState: BlockchainSnapshot;
    let currentTime: number;
    let fomo4dSettings: any;

    beforeAll(async () => {
        code = await compile('Fomo4d');
        walletCode = await compile('JettonWallet');
        blockchain = await Blockchain.create();
        deployer = await blockchain.treasury('deployer');
        currentTime = ~~(Date.now() / 1000);
        const jettonContent = Cell.fromHex('b5ee9c720101020100910001fe0168747470733a2f2f676973742e67697468756275736572636f6e74656e742e636f6d2f5261696e426f6c747a2f38646465663639656439623032626630383763313438336665306363653939382f7261772f333662653365666461366262393938613465653339356466323062386635313639343738326637352f78746f01001a6e2d746573742d312e6a736f6e');

        fomo4dSettings = {
            id: 0,
            startTime: currentTime,
            rewardPoolBalance: 0n,
            lastBuyTime: currentTime,
            lastBuyerAddress: deployer.address,
            lastBuyerClaimed: false,
            adminClaimed: false,
            paused: false,
            totalSupply: 0n,
            adminAddress: deployer.address,
            content: jettonContent,
            jettonWalletCode: walletCode,
        }

        fomo4d = blockchain.openContract(
            Fomo4d.createFromConfig(
                fomo4dSettings,
                code
            )
        );

        if (_DEBUG_MODE) {
            blockchain.verbosity = {
                blockchainLogs: true,
                vmLogs: 'vm_logs_full',
                debugLogs: true,
                print: true
            }
        }

        const deployResult = await fomo4d.sendDeploy(deployer.getSender(), toNano('0.05'));

        expect(deployResult.transactions).toHaveTransaction({
            from: deployer.address,
            to: fomo4d.address,
            deploy: true,
            success: true,
        });

        blockchainState = blockchain.snapshot();
    });

    beforeEach(async () => {
        await blockchain.loadFrom(blockchainState)
        blockchain.now = currentTime + 1;
    });

    it('should deploy', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        const vals = await fomo4d.getContractData();

        for (const [key, value] of Object.entries(vals)) {
            if (key === 'balance') {
                continue
            }
            if (key === 'rewardPoolBalance' || key === 'totalSupply') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            } else if (key === 'content' || key === 'jettonWalletCode') {
                expect((value as Cell).toBoc().toString('base64')).toBe((fomo4dValues[key] as Cell).toBoc().toString('base64'));
            } else if (key === 'lastBuyerAddress' || key === 'adminAddress') {
                expect((value as Address).toString()).toBe((fomo4dValues[key] as Address).toString());
            } else {
                expect(value).toBe(fomo4dValues[key]);
            }
        }
    });

    it('should buy-in successfully', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        const contractOriginalBalance = (await fomo4d.getContractData()).balance;

        const randomBuyer = await blockchain.treasury('randomBuyer', {
            balance: toNano('100'),
        });

        const amount = 100n;
        const sendingValue = toNano('0.1') + amount * constants.PHASE_0_PRICE
        const buyInResult = await fomo4d.sendBuy(
            randomBuyer.getSender(),
            randomBuyer.address,
            amount,
            {
                notify: true,
                returnExcess: true,
                value: sendingValue,
            });
        const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: true,
        });
        expect(buyInResult.transactions).toHaveTransaction({
            from: fomo4d.address,
            to: jettonWalletAddress,
            success: true
        })

        const fomo4dWallet: SandboxContract<JettonWallet> = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
        const fomo4dWalletBalance = (await fomo4dWallet.getData()).balance;
        expect(fomo4dWalletBalance).toBe(amount);

        const vals = await fomo4d.getContractData();

        // update current state
        fomo4dValues.rewardPoolBalance += amount * constants.PHASE_0_PRICE;
        fomo4dValues.lastBuyTime = blockchain.now;
        fomo4dValues.lastBuyerAddress = randomBuyer.address;
        fomo4dValues.totalSupply += amount;

        // check
        for (const [key, value] of Object.entries(vals)) {
            if (key === 'balance') {
                continue
            }
            if (key === 'rewardPoolBalance' || key === 'totalSupply') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            } else if (key === 'content' || key === 'jettonWalletCode') {
                expect((value as Cell).toBoc().toString('base64')).toBe((fomo4dValues[key] as Cell).toBoc().toString('base64'));
            } else if (key === 'lastBuyerAddress' || key === 'adminAddress') {
                expect((value as Address).toString()).toBe((fomo4dValues[key] as Address).toString());
            } else {
                expect(value).toBe(fomo4dValues[key]);
            }
        }

        // sanity check
        expect(vals.balance - contractOriginalBalance).toBeGreaterThan(vals.rewardPoolBalance);
        expect(randomBuyer.getBalance()).resolves.toBeGreaterThan(toNano('100') - sendingValue);
    });

    it('should not buy-in if paused', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        const pauseResult = await fomo4d.sendPause(deployer.getSender());
        expect(pauseResult.transactions).toHaveTransaction({
            from: deployer.address,
            to: fomo4d.address,
            success: true,
        });

        const isPaused = (await fomo4d.getContractData()).paused;
        expect(isPaused).toBe(true);

        const randomBuyer = await blockchain.treasury('randomBuyer', {
            balance: toNano('100'),
        });

        const amount = 100n;
        const sendingValue = toNano('0.1') + amount * constants.PHASE_0_PRICE
        const buyInResult = await fomo4d.sendBuy(
            randomBuyer.getSender(),
            randomBuyer.address,
            amount,
            {
                notify: true,
                returnExcess: true,
                value: sendingValue,
            });

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: false,
            exitCode: ERR_PAUSED
        });


        const vals = await fomo4d.getContractData();

        // update current state
        fomo4dValues.paused = true;

        // check
        for (const [key, value] of Object.entries(vals)) {
            if (key === 'balance') {
                continue
            }
            if (key === 'rewardPoolBalance' || key === 'totalSupply') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            } else if (key === 'content' || key === 'jettonWalletCode') {
                expect((value as Cell).toBoc().toString('base64')).toBe((fomo4dValues[key] as Cell).toBoc().toString('base64'));
            } else if (key === 'lastBuyerAddress' || key === 'adminAddress') {
                expect((value as Address).toString()).toBe((fomo4dValues[key] as Address).toString());
            } else {
                expect(value).toBe(fomo4dValues[key]);
            }
        }
    })

    it('should buy-in if paused then resume', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        const pauseResult = await fomo4d.sendPause(deployer.getSender());
        expect(pauseResult.transactions).toHaveTransaction({
            from: deployer.address,
            to: fomo4d.address,
            success: true,
        });

        let isPaused = (await fomo4d.getContractData()).paused;
        expect(isPaused).toBe(true);

        const resumeResult = await fomo4d.sendResume(deployer.getSender());
        expect(resumeResult.transactions).toHaveTransaction({
            from: deployer.address,
            to: fomo4d.address,
            success: true,
        });

        isPaused = (await fomo4d.getContractData()).paused;
        expect(isPaused).toBe(false);

        const randomBuyer = await blockchain.treasury('randomBuyer', {
            balance: toNano('100'),
        });

        const amount = 100n;
        const sendingValue = toNano('0.1') + amount * constants.PHASE_0_PRICE
        const buyInResult = await fomo4d.sendBuy(
            randomBuyer.getSender(),
            randomBuyer.address,
            amount,
            {
                notify: true,
                returnExcess: true,
                value: sendingValue,
            });

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: true,
        });

        const vals = await fomo4d.getContractData();

        // update current state
        fomo4dValues.rewardPoolBalance += amount * constants.PHASE_0_PRICE;
        fomo4dValues.lastBuyTime = blockchain.now;
        fomo4dValues.lastBuyerAddress = randomBuyer.address;
        fomo4dValues.totalSupply += amount;

        // check
        for (const [key, value] of Object.entries(vals)) {
            if (key === 'balance') {
                continue
            }
            if (key === 'rewardPoolBalance' || key === 'totalSupply') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            } else if (key === 'content' || key === 'jettonWalletCode') {
                expect((value as Cell).toBoc().toString('base64')).toBe((fomo4dValues[key] as Cell).toBoc().toString('base64'));
            } else if (key === 'lastBuyerAddress' || key === 'adminAddress') {
                expect((value as Address).toString()).toBe((fomo4dValues[key] as Address).toString());
            } else {
                expect(value).toBe(fomo4dValues[key]);
            }
        }
    })
});
