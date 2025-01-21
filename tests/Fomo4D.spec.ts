const _DEBUG_MODE = false;

import { Blockchain, SandboxContract, TreasuryContract, BlockchainSnapshot, Verbosity } from '@ton/sandbox';
import { Cell, toNano, Address } from '@ton/core';
import { Fomo4d } from '../wrappers/Fomo4d';
import '@ton/test-utils';
import { compile } from '@ton/blueprint';
import { ERR_GAME_ENDED, ERR_GAME_NOT_ENDED, ERR_NOT_STARTED, ERR_PAUSED } from '../wrappers/common/errcodes';
import { JettonWallet } from '../wrappers/JettonWallet';
import { OP_BURN, OP_CLAIM, OP_REWARD } from '../wrappers/common/opcodes';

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

    DURATION_UNTIL_END: 60 * 60, // 1 hr

    DEV_PERCENTAGE: 15n,
    ALL_OTHERS_PERCENTAGE: 35n,
    LAST_BUYER_PERCENTAGE: 50n,
}

const getCurrentPrice = (timeDelta: number) => {
    if (timeDelta >= constants.TIME_THRESHOLD_4) {
        return constants.PHASE_4_PRICE;
    } else if (timeDelta >= constants.TIME_THRESHOLD_3) {
        return constants.PHASE_3_PRICE;
    } else if (timeDelta >= constants.TIME_THRESHOLD_2) {
        return constants.PHASE_2_PRICE;
    } else if (timeDelta >= constants.TIME_THRESHOLD_1) {
        return constants.PHASE_1_PRICE;
    } else {
        return constants.PHASE_0_PRICE;
    }
}
const getCurrentCost = (tokenAmount: bigint, currentTime: number, startTime: number) => {
    return getCurrentPrice(currentTime - startTime) * tokenAmount;
}
const getRewardTonAmount = (tokenAmount: bigint, totalTokenSupplyAmount: bigint, rewardPoolTonAmount: bigint, percentage: bigint) => {
    const mantissa = 1000000000n;
    const rewardMantissa = (rewardPoolTonAmount * tokenAmount * percentage * mantissa) / (totalTokenSupplyAmount * 100n);
    return rewardMantissa / mantissa;
}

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
        currentTime = ~~(1737368650341 / 1000);
        blockchain.now = currentTime - 60 * 60 * 24 * 365; // 1 year ago
        deployer = await blockchain.treasury('deployer');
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
        blockchain.verbosity = {
            blockchainLogs: false,
            vmLogs: 'vm_logs',
            debugLogs: true,
            print: _DEBUG_MODE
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
        const contractOriginalBalance = await fomo4d.getBalance();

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
        const balance = await fomo4d.getBalance();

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
        expect(balance - contractOriginalBalance).toBeGreaterThan(vals.rewardPoolBalance);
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

    it('should buy-in successfully by many users at random timepoint', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        const contractOriginalBalance = await fomo4d.getBalance();

        const totalBuyers = 200;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        const amount = 1000n;
        for (const randomBuyer of randomBuyers) {
            // set random time after
            const timeDelta = ~~(Math.random() * (constants.DURATION_UNTIL_END - 1));
            blockchain.now = blockchain.now !== undefined ? blockchain.now + timeDelta : currentTime + timeDelta + 1;

            // update here
            fomo4dValues.rewardPoolBalance += getCurrentCost(amount, blockchain.now, fomo4dValues.startTime);

            const sendingValue = toNano('0.1') + getCurrentCost(amount, blockchain.now, fomo4dValues.startTime);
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
        }

        const vals = await fomo4d.getContractData();
        const balance = await fomo4d.getBalance();

        // update current state
        fomo4dValues.lastBuyTime = blockchain.now;
        fomo4dValues.lastBuyerAddress = randomBuyers[randomBuyers.length - 1].address;
        fomo4dValues.totalSupply += BigInt(totalBuyers) * amount;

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
        expect(balance - contractOriginalBalance).toBeGreaterThan(vals.rewardPoolBalance);
    });

    it('should not buy-in if game ended', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        blockchain.now = fomo4dValues.startTime + constants.DURATION_UNTIL_END + 1;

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
            exitCode: ERR_GAME_ENDED
        });

        const vals = await fomo4d.getContractData();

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

    it('should not buy-in if game not started', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        blockchain.now = fomo4dValues.startTime - 1;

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
            exitCode: ERR_NOT_STARTED
        });

        const vals = await fomo4d.getContractData();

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

    it('should claim reward successfully by many users', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        const contractOriginalBalance = await fomo4d.getBalance();

        const totalBuyers = 5;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        const amount = 1000n;
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];
            // update here
            fomo4dValues.rewardPoolBalance += getCurrentCost(amount, blockchain.now!, fomo4dValues.startTime);
            fomo4dValues.lastBuyTime = blockchain.now;
            fomo4dValues.lastBuyerAddress = randomBuyer.address;
            fomo4dValues.totalSupply += amount;

            const sendingValue = toNano('0.1') + getCurrentCost(amount, blockchain.now!, fomo4dValues.startTime);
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
        }

        // end game
        blockchain.now = blockchain.now !== undefined ? blockchain.now + constants.DURATION_UNTIL_END + 1 : fomo4dValues.startTime + constants.DURATION_UNTIL_END + 1;

        const sendingValue = toNano('0.1');
        const fwdFee = toNano('0.006');
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];

            const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);
            const fomo4dWallet = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
            const claimResult = await fomo4dWallet.sendBurn(
                randomBuyer.getSender(),
                amount,
                {
                    returnExcess: true,
                    value: sendingValue,
                });

            expect(claimResult.transactions).toHaveTransaction({
                from: randomBuyer.address,
                to: fomo4dWallet.address,
                success: true,
                op: OP_BURN
            });
            expect(claimResult.transactions).toHaveTransaction({
                from: fomo4dWallet.address,
                to: fomo4d.address,
                success: true,
                op: OP_CLAIM
            })
            expect(claimResult.transactions).toHaveTransaction({
                from: fomo4d.address,
                to: randomBuyer.address,
                success: true,
                op: OP_REWARD,
                value: (x) => BigInt(x ?? 0) >= getRewardTonAmount(amount, amount * BigInt(totalBuyers), fomo4dValues.rewardPoolBalance, constants.ALL_OTHERS_PERCENTAGE) - fwdFee
            })

            if (i === 0) {
                fomo4dValues.adminClaimed = true;
                expect(claimResult.transactions).toHaveTransaction({
                    from: fomo4d.address,
                    to: deployer.address,
                    success: true,
                    op: OP_REWARD,
                    value: (x) => BigInt(x ?? 0) >= getRewardTonAmount(1n, 1n, fomo4dValues.rewardPoolBalance, constants.DEV_PERCENTAGE) - fwdFee
                })
            }
        }

        // last buyer claim
        const lastBuyer = randomBuyers[totalBuyers - 1];
        expect(lastBuyer.address.toString()).toBe(fomo4dValues.lastBuyerAddress.toString());
        const lastClaimResult = await fomo4d.sendClaim(
            lastBuyer.getSender(),
            {
                value: sendingValue,
            });
        fomo4dValues.lastBuyerClaimed = true;

        expect(lastClaimResult.transactions).toHaveTransaction({
            from: lastBuyer.address,
            to: fomo4d.address,
            success: true,
            op: OP_CLAIM
        })
        expect(lastClaimResult.transactions).toHaveTransaction({
            from: fomo4d.address,
            to: lastBuyer.address,
            success: true,
            op: OP_REWARD,
            value: (x) => BigInt(x ?? 0) >= getRewardTonAmount(1n, 1n, fomo4dValues.rewardPoolBalance, constants.LAST_BUYER_PERCENTAGE) - fwdFee + sendingValue
        })

        const vals = await fomo4d.getContractData();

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
    });

    it('should fail claim reward before game ends', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        const totalBuyers = 5;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        const amount = 1000n;
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];
            // update here
            fomo4dValues.rewardPoolBalance += getCurrentCost(amount, blockchain.now!, fomo4dValues.startTime);
            fomo4dValues.lastBuyTime = blockchain.now;
            fomo4dValues.lastBuyerAddress = randomBuyer.address;
            fomo4dValues.totalSupply += amount;

            const sendingValue = toNano('0.1') + getCurrentCost(amount, blockchain.now!, fomo4dValues.startTime);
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
        }

        const sendingValue = toNano('0.1');
        const fwdFee = toNano('0.006');
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];

            const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);
            const fomo4dWallet = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
            const claimResult = await fomo4dWallet.sendBurn(
                randomBuyer.getSender(),
                amount,
                {
                    returnExcess: true,
                    value: sendingValue,
                });

            expect(claimResult.transactions).toHaveTransaction({
                from: randomBuyer.address,
                to: fomo4dWallet.address,
                success: true,
                op: OP_BURN
            });
            expect(claimResult.transactions).toHaveTransaction({
                from: fomo4dWallet.address,
                to: fomo4d.address,
                success: false,
                exitCode: ERR_GAME_NOT_ENDED
            });
            expect(claimResult.transactions).toHaveTransaction({
                from: fomo4d.address,
                to: fomo4dWallet.address,
                success: true,
                op: 0xffffffff
            });

            const vals = await fomo4dWallet.getData();
            expect(vals.balance).toBe(amount);

            if (i === 0) {
                expect(claimResult.transactions).not.toHaveTransaction({
                    from: fomo4d.address,
                    to: deployer.address,
                    success: true,
                    op: OP_REWARD,
                    value: (x) => BigInt(x ?? 0) >= getRewardTonAmount(1n, 1n, fomo4dValues.rewardPoolBalance, constants.DEV_PERCENTAGE) - fwdFee
                })
            }
        }

        // last buyer claim
        const lastBuyer = randomBuyers[totalBuyers - 1];
        expect(lastBuyer.address.toString()).toBe(fomo4dValues.lastBuyerAddress.toString());
        const lastClaimResult = await fomo4d.sendClaim(
            lastBuyer.getSender(),
            {
                value: sendingValue,
            });

        expect(lastClaimResult.transactions).toHaveTransaction({
            from: lastBuyer.address,
            to: fomo4d.address,
            success: false,
            op: OP_CLAIM,
            exitCode: ERR_GAME_NOT_ENDED
        })

        const vals = await fomo4d.getContractData();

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
    });
});
