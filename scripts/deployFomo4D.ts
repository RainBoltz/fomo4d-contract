import { toNano, beginCell } from '@ton/core';
import { Fomo4d } from '../wrappers/Fomo4d';
import { compile, NetworkProvider } from '@ton/blueprint';

export async function run(provider: NetworkProvider) {
    const jettonContent = beginCell().storeUint(1, 8).storeStringTail("https://gist.githubusercontent.com/thewildanimal/8936433cd2df59caca7324a4aec32b5f/raw/35138049d25c67c74df7f45b631ae42e0395ee14/fomo4d-test.json").endCell()
    const deployerAddress = provider.sender().address!;
    const initTokenPrice = toNano("0.08")
    const startTime = ~~(Date.parse("2025-01-23T22:00:00.000") / 1000);
    const contractId = 888;
    const walletCode = await compile('JettonWallet');
    const MAX_GAME_DURATION = 60 * 60 * 24;
    const OFFICIAL_GIVEAWAY = toNano("10.0")

    const fomo4d = provider.open(
        Fomo4d.createFromConfig(
            {
                id: contractId,
                startTime: startTime,
                rewardPoolBalance: OFFICIAL_GIVEAWAY,
                tokenPrice: initTokenPrice,
                endTime: startTime + MAX_GAME_DURATION,
                lastBuyerAddress: deployerAddress,
                lastBuyerClaimed: false,
                adminClaimed: false,
                paused: false,
                totalSupply: 0n,
                adminAddress: deployerAddress,
                content: jettonContent,
                jettonWalletCode: walletCode,
            },
            await compile('Fomo4d')
        )
    );

    await fomo4d.sendDeploy(provider.sender(), OFFICIAL_GIVEAWAY + toNano('0.05'));

    await provider.waitForDeploy(fomo4d.address);

}
