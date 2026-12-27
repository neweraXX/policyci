// Which network an address lives on. The network is part of what a contract address is hashed from, so the same
// address is never a contract on both, and asking both at once finds the right one.
import { ContractError, NotAnAccount } from './chain.mjs';
import { NotAChange } from './preview.mjs';

export const NETWORKS = Object.freeze({
  testnet: 'https://soroban-testnet.stellar.org',
  mainnet: 'https://mainnet.sorobanrpc.com',
});

/** Some network gave no answer, so whether the account exists is not known. `without` are the ones that said they have none. */
export class NotAsked extends Error {
  constructor(networks, without, cause) { super(cause.message, { cause }); Object.assign(this, { networks, without }); }
}

// The text is wrong, or the account was found and refused the change: the other network cannot say anything better.
const isFinal = (error) => error instanceof NotAChange || error instanceof ContractError;

/** Calls `ask(url)` for every network and gives the first answer. "No such account" takes the word of all of them. */
export function onNetworks(ask, names = Object.keys(NETWORKS)) {
  return new Promise((resolve, reject) => {
    const failed = new Map();
    const settle = (name, error) => {
      failed.set(name, error);
      if (isFinal(error)) reject(error);
      if (failed.size < names.length) return;
      const without = names.filter((each) => failed.get(each) instanceof NotAnAccount);
      const silent = names.filter((each) => !without.includes(each));
      reject(silent.length ? new NotAsked(silent, without, failed.get(silent[0])) : error);
    };
    for (const name of names) ask(NETWORKS[name]).then((value) => resolve({ network: name, value }), (error) => settle(name, error));
  });
}
