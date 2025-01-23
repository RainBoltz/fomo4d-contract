const _DEBUG_MODE = false;

import { Blockchain, SandboxContract, TreasuryContract, BlockchainSnapshot, Verbosity } from '@ton/sandbox';
import { Cell, toNano, Address } from '@ton/core';
import { Fomo4d, Fomo4dConfig, Fomo4dParams } from '../wrappers/Fomo4d';
import '@ton/test-utils';
import { compile } from '@ton/blueprint';
import { ERR_GAME_ENDED, ERR_GAME_NOT_ENDED, ERR_NOT_STARTED, ERR_PAUSED } from '../wrappers/common/errcodes';
import { JettonWallet } from '../wrappers/JettonWallet';
import { OP_BURN, OP_BUY, OP_CLAIM, OP_INTERNAL_TRANSFER, OP_REWARD } from '../wrappers/common/opcodes';

const MANTISSA = 1000000000000000000n

const divRoundBn = (n: bigint, d: bigint) => n / d + (n % d >= d / 2n ? 1n : 0n)

const getRewardTonAmount = (tokenAmount: bigint, totalTokenSupplyAmount: bigint, rewardPoolTonAmount: bigint, percentage: bigint) => {
    return (rewardPoolTonAmount * tokenAmount * percentage * MANTISSA) / (totalTokenSupplyAmount * 100n * MANTISSA);
}

describe('Fomo4d', () => {
    let code: Cell;
    let walletCode: Cell;
    let blockchain: Blockchain;
    let deployer: SandboxContract<TreasuryContract>;
    let fomo4d: SandboxContract<Fomo4d>;
    let blockchainState: BlockchainSnapshot;
    let currentTime: number;
    let fomo4dSettings: Fomo4dConfig;
    let constants: Fomo4dParams;

    // utilities
    const getCurrentCost = async (amount: bigint): Promise<bigint> => {
        return (await fomo4d.getCurrentTokenPrice()) * amount;
    }

    const checkFomo4dValues = async (fomo4dValues: Fomo4dConfig) => {
        const vals = await fomo4d.getContractData();
        for (const [key, value] of Object.entries(vals)) {
            // if (key === 'rewardPoolBalance' || key === 'totalSupply' || key === 'tokenPrice') {
            //     expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            if (key === 'rewardPoolBalance') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            } else if (key === 'totalSupply') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            } else if (key === 'tokenPrice') {
                expect((value as bigint).toString()).toBe((fomo4dValues[key] as bigint).toString());
            }

            else if (key === 'content' || key === 'jettonWalletCode') {
                expect((value as Cell).toBoc().toString('base64')).toBe((fomo4dValues[key] as Cell).toBoc().toString('base64'));
            } else if (key === 'lastBuyerAddress' || key === 'adminAddress') {
                expect((value as Address).toString()).toBe((fomo4dValues[key] as Address).toString());
            } else {
                expect(value).toBe(fomo4dValues[key as keyof Fomo4dConfig]);
            }
        }
    }

    const standardBuy = async (buyer: SandboxContract<TreasuryContract>, amount: bigint, fee: bigint = toNano('0.1'), spreadPercentage: bigint = 5n) => {
        const cost = await getCurrentCost(amount);
        const possibleSpread = cost * spreadPercentage / 100n; // 5%
        const sendingValue = cost + fee + possibleSpread;
        const result = await fomo4d.sendBuy(
            buyer.getSender(),
            buyer.address,
            amount,
            {
                notify: true,
                returnExcess: true,
                value: sendingValue,
            });
        return {
            result,
            cost,
            spread: possibleSpread,
            sendingValue
        }
    }

    const standardClaim = async (claimer: SandboxContract<TreasuryContract>, amount: bigint = -1n, fee: bigint = toNano('0.1')) => {
        const jettonWalletAddress = await fomo4d.getWalletAddress(claimer.address);
        const fomo4dWallet = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
        if (amount < 0n) {
            amount = (await fomo4dWallet.getData()).balance;
        }

        const sendingValue = fee;
        const result = await fomo4dWallet.sendBurn(
            claimer.getSender(),
            amount,
            {
                returnExcess: true,
                value: sendingValue,
            });

        return {
            result,
            sendingValue
        }
    }

    const directClaim = async (claimer: SandboxContract<TreasuryContract>, fee: bigint = toNano('0.1')) => {
        const sendingValue = fee;
        const result = await fomo4d.sendClaim(
            claimer.getSender(),
            {
                value: sendingValue,
            });
        return {
            result,
            sendingValue
        }
    }

    beforeAll(async () => {
        code = await compile('Fomo4d');
        walletCode = await compile('JettonWallet');
        blockchain = await Blockchain.create();
        currentTime = ~~(1737368650341 / 1000);
        blockchain.now = currentTime - 60 * 60 * 24 * 365; // we deploy this contract 1 year ago
        deployer = await blockchain.treasury('deployer');
        const jettonContent = Cell.fromHex('b5ee9c720101020100910001fe0168747470733a2f2f676973742e67697468756275736572636f6e74656e742e636f6d2f5261696e426f6c747a2f38646465663639656439623032626630383763313438336665306363653939382f7261772f333662653365666461366262393938613465653339356466323062386635313639343738326637352f78746f01001a6e2d746573742d312e6a736f6e');
        const MAX_GAME_DURATION = 60 * 60 * 24;
        const INIT_TOKEN_PRICE = 1000000n; // 0.001 TON

        fomo4dSettings = {
            id: 0,
            startTime: currentTime,
            rewardPoolBalance: 0n,
            tokenPrice: INIT_TOKEN_PRICE,
            endTime: currentTime + MAX_GAME_DURATION,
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

        constants = await fomo4d.getParams();

        // sanity check
        expect(constants.MAX_GAME_DURATION).toBe(MAX_GAME_DURATION);

        blockchainState = blockchain.snapshot();
    });

    beforeEach(async () => {
        await blockchain.loadFrom(blockchainState)
        blockchain.now = currentTime; // start game
    });

    it('should deploy', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        await checkFomo4dValues(fomo4dValues);
    });

    it('should buy-in successfully', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        const contractOriginalBalance = await fomo4d.getBalance();

        const randomBuyer = await blockchain.treasury('randomBuyer', {
            balance: toNano('100'),
        });

        const amount = 100n;
        const { result: buyInResult, cost, sendingValue } = await standardBuy(randomBuyer, amount);

        const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: true,
            op: OP_BUY
        });
        expect(buyInResult.transactions).toHaveTransaction({
            from: fomo4d.address,
            to: jettonWalletAddress,
            success: true,
            op: OP_INTERNAL_TRANSFER
        })

        const fomo4dWallet: SandboxContract<JettonWallet> = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
        const fomo4dWalletBalance = (await fomo4dWallet.getData()).balance;
        expect(fomo4dWalletBalance).toBe(amount);

        // update current state
        fomo4dValues.rewardPoolBalance += cost;
        fomo4dValues.endTime = blockchain.now! + constants.MAX_GAME_DURATION;
        fomo4dValues.lastBuyerAddress = randomBuyer.address;
        fomo4dValues.totalSupply += amount;
        fomo4dValues.tokenPrice += divRoundBn(fomo4dValues.tokenPrice * MANTISSA * constants.PRICE_INCREASE_PERMILLAGE, MANTISSA * 1000n);

        // check values
        await checkFomo4dValues(fomo4dValues);

        // sanity check
        const { rewardPoolBalance } = await fomo4d.getContractData();
        const balance = await fomo4d.getBalance();
        //console.log(`rewardPoolBalance: ${rewardPoolBalance}, balance: ${balance}, contractOriginalBalance: ${contractOriginalBalance}`);
        expect(balance - contractOriginalBalance).toBeGreaterThanOrEqual(rewardPoolBalance);
        expect(randomBuyer.getBalance()).resolves.toBeGreaterThanOrEqual(toNano('100') - sendingValue);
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
        const { result: buyInResult } = await standardBuy(randomBuyer, amount);

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: false,
            exitCode: ERR_PAUSED
        });

        // update current state
        fomo4dValues.paused = true;

        // check
        await checkFomo4dValues(fomo4dValues);
    })

    it('should buy-in if resume after paused ', async () => {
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

        // go to 1 minutes after
        blockchain.now = blockchain.now !== undefined ? blockchain.now + 60 : currentTime + 60;

        const amount = 100n;

        // update current state
        fomo4dValues.rewardPoolBalance += await getCurrentCost(amount);
        fomo4dValues.endTime = Math.min(blockchain.now + constants.MAX_GAME_DURATION, fomo4dValues.endTime + constants.ADD_DURATION_PER_BUY);
        fomo4dValues.lastBuyerAddress = randomBuyer.address;
        fomo4dValues.totalSupply += amount;
        fomo4dValues.tokenPrice += divRoundBn(fomo4dValues.tokenPrice * MANTISSA * constants.PRICE_INCREASE_PERMILLAGE, MANTISSA * 1000n);

        // buy
        const { result: buyInResult } = await standardBuy(randomBuyer, amount);

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: true,
        });

        // check
        await checkFomo4dValues(fomo4dValues);
    })

    it('should buy-in successfully by many users at random timepoint', async () => {
        const fomo4dValues = { ...fomo4dSettings };
        const contractOriginalBalance = await fomo4d.getBalance();

        const totalBuyers = 200;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        const amount = 500n;
        for (const randomBuyer of randomBuyers) {
            // set random time after
            const timeDelta = ~~(Math.random() * constants.ADD_DURATION_PER_BUY) + 1;
            blockchain.now = blockchain.now !== undefined ? blockchain.now + timeDelta : currentTime + timeDelta + 1;

            // update current state
            fomo4dValues.rewardPoolBalance += await getCurrentCost(amount);
            fomo4dValues.endTime = Math.min(blockchain.now + constants.MAX_GAME_DURATION, fomo4dValues.endTime + constants.ADD_DURATION_PER_BUY);
            fomo4dValues.lastBuyerAddress = randomBuyer.address;
            fomo4dValues.totalSupply += amount;
            fomo4dValues.tokenPrice += divRoundBn(fomo4dValues.tokenPrice * MANTISSA * constants.PRICE_INCREASE_PERMILLAGE, MANTISSA * 1000n);

            // buy
            const { result: buyInResult } = await standardBuy(randomBuyer, amount);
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

        // check
        await checkFomo4dValues(fomo4dValues);

        // sanity check
        const { rewardPoolBalance } = await fomo4d.getContractData();
        const balance = await fomo4d.getBalance();
        expect(balance - contractOriginalBalance).toBeGreaterThan(rewardPoolBalance);
    });

    it('should not buy-in if game ended', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        blockchain.now = fomo4dValues.endTime;

        const randomBuyer = await blockchain.treasury('randomBuyer', {
            balance: toNano('100'),
        });


        const amount = 100n;
        const { result: buyInResult } = await standardBuy(randomBuyer, amount);

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: false,
            exitCode: ERR_GAME_ENDED
        });

        // check
        await checkFomo4dValues(fomo4dValues);
    })

    it('should not buy-in if game not started', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        blockchain.now = fomo4dValues.startTime - 1; // back to the past, not started

        const randomBuyer = await blockchain.treasury('randomBuyer', {
            balance: toNano('100'),
        });

        const amount = 100n;
        const { result: buyInResult } = await standardBuy(randomBuyer, amount);

        expect(buyInResult.transactions).toHaveTransaction({
            from: randomBuyer.address,
            to: fomo4d.address,
            success: false,
            exitCode: ERR_NOT_STARTED
        });

        // check
        await checkFomo4dValues(fomo4dValues);
    })

    it('should claim reward successfully by many users', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        const totalBuyers = 5;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        const amount = 500n;
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];
            // update here
            fomo4dValues.rewardPoolBalance += await getCurrentCost(amount);
            fomo4dValues.endTime = Math.min(blockchain.now! + constants.MAX_GAME_DURATION, fomo4dValues.endTime + constants.ADD_DURATION_PER_BUY);
            fomo4dValues.lastBuyerAddress = randomBuyer.address;
            fomo4dValues.totalSupply += amount;
            fomo4dValues.tokenPrice += divRoundBn(fomo4dValues.tokenPrice * MANTISSA * constants.PRICE_INCREASE_PERMILLAGE, MANTISSA * 1000n);

            // buy
            const { result: buyInResult } = await standardBuy(randomBuyer, amount);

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
        blockchain.now = fomo4dValues.endTime;

        // claim
        const fwdFee = toNano('0.006'); // assume the forwarding fee is 0.006 TON
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];

            const { result: claimResult } = await standardClaim(randomBuyer);

            const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);
            const fomo4dWallet = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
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
        }

        // last buyer claim
        const lastBuyer = randomBuyers[totalBuyers - 1];
        const { result: lastClaimResult, sendingValue } = await directClaim(lastBuyer);

        // update lastBuyerClaimed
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

        // check
        await checkFomo4dValues(fomo4dValues);

        // wait a while later
        blockchain.now = fomo4dValues.endTime + constants.ADMIN_WITHDRAW_DELAY;

        // admin withdraw
        const adminWithdrawResult = await fomo4d.sendTouch(deployer.getSender());

        expect(adminWithdrawResult.transactions).toHaveTransaction({
            from: fomo4d.address,
            to: deployer.address,
            success: true,
            op: OP_REWARD,
            value: (x) => BigInt(x ?? 0) >= getRewardTonAmount(1n, 1n, fomo4dValues.rewardPoolBalance, constants.DEV_PERCENTAGE) - fwdFee
        })

        // check
        const { adminClaimed } = await fomo4d.getContractData();
        expect(adminClaimed).toBe(true);
    });

    it('should claim reward successfully by only 1 user', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        const totalBuyers = 1;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        const amount = 500n;
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];
            // update here
            fomo4dValues.rewardPoolBalance += await getCurrentCost(amount);
            fomo4dValues.endTime = Math.min(blockchain.now! + constants.MAX_GAME_DURATION, fomo4dValues.endTime + constants.ADD_DURATION_PER_BUY);
            fomo4dValues.lastBuyerAddress = randomBuyer.address;
            fomo4dValues.totalSupply += amount;
            fomo4dValues.tokenPrice += divRoundBn(fomo4dValues.tokenPrice * MANTISSA * constants.PRICE_INCREASE_PERMILLAGE, MANTISSA * 1000n);

            // buy
            const { result: buyInResult } = await standardBuy(randomBuyer, amount);

            const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);

            expect(buyInResult.transactions).toHaveTransaction({
                from: randomBuyer.address,
                to: fomo4d.address,
                success: true,
                op: OP_BUY
            });
            expect(buyInResult.transactions).toHaveTransaction({
                from: fomo4d.address,
                to: jettonWalletAddress,
                success: true,
                op: OP_INTERNAL_TRANSFER
            })
        }

        // end game
        blockchain.now = fomo4dValues.endTime;

        // claim
        const fwdFee = toNano('0.006'); // assume the forwarding fee is 0.006 TON
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];

            const { result: claimResult } = await standardClaim(randomBuyer);

            const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);
            const fomo4dWallet = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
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
        }

        // last buyer claim
        const lastBuyer = randomBuyers[totalBuyers - 1];
        const { result: lastClaimResult, sendingValue } = await directClaim(lastBuyer);

        // update lastBuyerClaimed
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

        // check
        await checkFomo4dValues(fomo4dValues);

        // wait a while later
        blockchain.now = fomo4dValues.endTime + constants.ADMIN_WITHDRAW_DELAY;

        // admin withdraw
        const adminWithdrawResult = await fomo4d.sendTouch(deployer.getSender());

        expect(adminWithdrawResult.transactions).toHaveTransaction({
            from: fomo4d.address,
            to: deployer.address,
            success: true,
            op: OP_REWARD,
            value: (x) => BigInt(x ?? 0) >= getRewardTonAmount(1n, 1n, fomo4dValues.rewardPoolBalance, constants.DEV_PERCENTAGE) - fwdFee
        })

        // check
        const { adminClaimed } = await fomo4d.getContractData();
        expect(adminClaimed).toBe(true);
    });

    it('should fail claim reward before game ends', async () => {
        const fomo4dValues = { ...fomo4dSettings };

        const totalBuyers = 5;
        const randomBuyers = await blockchain.createWallets(totalBuyers, {
            balance: toNano('10000'),
        })

        // buy
        const amount = 500n;
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];
            // update here
            fomo4dValues.rewardPoolBalance += await getCurrentCost(amount);
            fomo4dValues.endTime = Math.min(blockchain.now! + constants.MAX_GAME_DURATION, fomo4dValues.endTime + constants.ADD_DURATION_PER_BUY);
            fomo4dValues.lastBuyerAddress = randomBuyer.address;
            fomo4dValues.totalSupply += amount;
            fomo4dValues.tokenPrice += divRoundBn(fomo4dValues.tokenPrice * MANTISSA * constants.PRICE_INCREASE_PERMILLAGE, MANTISSA * 1000n);

            const { result: buyInResult } = await standardBuy(randomBuyer, amount);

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

        // claim
        for (let i = 0; i < totalBuyers; i++) {
            const randomBuyer = randomBuyers[i];

            const { result: claimResult } = await standardClaim(randomBuyer);

            const jettonWalletAddress = await fomo4d.getWalletAddress(randomBuyer.address);
            const fomo4dWallet = blockchain.openContract(JettonWallet.createFromAddress(jettonWalletAddress));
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
                op: OP_CLAIM,
                exitCode: ERR_GAME_NOT_ENDED
            });
            expect(claimResult.transactions).toHaveTransaction({
                from: fomo4d.address,
                to: fomo4dWallet.address,
                success: true,
                op: 0xffffffff
            });

            // the burnt tokens should be restored
            const vals = await fomo4dWallet.getData();
            expect(vals.balance).toBe(amount);
        }

        // last buyer claim
        const lastBuyer = randomBuyers[totalBuyers - 1];

        const { result: lastClaimResult } = await directClaim(lastBuyer);

        expect(lastClaimResult.transactions).toHaveTransaction({
            from: lastBuyer.address,
            to: fomo4d.address,
            success: false,
            op: OP_CLAIM,
            exitCode: ERR_GAME_NOT_ENDED
        })

        // admin rug
        const adminRugResult = await fomo4d.sendTouch(deployer.getSender());
        expect(adminRugResult.transactions).not.toHaveTransaction({
            from: fomo4d.address,
            to: deployer.address,
            success: true,
            op: OP_REWARD
        })

        // check
        await checkFomo4dValues(fomo4dValues);
    });
});
