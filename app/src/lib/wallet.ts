import { getAddress, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import { NETWORK_PASSPHRASE } from './config';

export interface WalletState {
  installed: boolean;
  address: string | null;
}

function errorMessage(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return 'Wallet error';
}

export async function walletState(): Promise<WalletState> {
  try {
    const connected = await isConnected();
    if (connected.error) return { installed: false, address: null };
    if (!connected.isConnected) return { installed: false, address: null };
    const current = await getAddress();
    return { installed: true, address: current.error ? null : current.address || null };
  } catch {
    return { installed: false, address: null };
  }
}

export async function connect(): Promise<string> {
  const access = await requestAccess();
  if (access.error) throw new Error(errorMessage(access.error));
  if (!access.address) throw new Error('Freighter did not return an address');
  return access.address;
}

/** Sign a prepared transaction XDR with Freighter and return the signed XDR. */
export async function sign(transactionXdr: string, address: string): Promise<string> {
  const result = await signTransaction(transactionXdr, {
    networkPassphrase: NETWORK_PASSPHRASE,
    address,
  });
  if (result.error) throw new Error(errorMessage(result.error));
  if (!result.signedTxXdr) throw new Error('Freighter returned an empty signature');
  return result.signedTxXdr;
}
