import { toNano } from '@ton/core';
import { Fomo4D } from '../wrappers/Fomo4d';
import { compile, NetworkProvider } from '@ton/blueprint';

export async function run(provider: NetworkProvider) {
    const fomo4D = provider.open(
        Fomo4D.createFromConfig(
            {
                id: Math.floor(Math.random() * 10000),
                counter: 0,
            },
            await compile('Fomo4D')
        )
    );

    await fomo4D.sendDeploy(provider.sender(), toNano('0.05'));

    await provider.waitForDeploy(fomo4D.address);

    console.log('ID', await fomo4D.getID());
}
