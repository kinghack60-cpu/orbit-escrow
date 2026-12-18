import { Networks } from '@stellar/stellar-sdk';

/** Everything here has a working default, so the app runs with no .env file. */
export const CONTRACT_ID =
  (import.meta.env.VITE_CONTRACT_ID as string | undefined) ||
  'CDQ7KKYWT3FF7QSQWYKAAXWYY42G77MX7CWSYO663KNU5GZ7THUXJ5UO';

/** Native XLM asset contract on testnet. */
export const TOKEN_ID =
  (import.meta.env.VITE_TOKEN_CONTRACT_ID as string | undefined) ||
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

export const RPC_URL =
  (import.meta.env.VITE_SOROBAN_RPC_URL as string | undefined) ||
  'https://soroban-testnet.stellar.org';

export const NETWORK_PASSPHRASE =
  (import.meta.env.VITE_NETWORK_PASSPHRASE as string | undefined) || Networks.TESTNET;

export const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** A funded testnet account used only to simulate read-only calls. */
export const READ_SOURCE =
  (import.meta.env.VITE_READ_SOURCE as string | undefined) ||
  'GC6DYK7JTTSWANCM7QKW4YTUE2HMRNS2LCXKRKFUVNIGQFVAYHOTEWSW';
