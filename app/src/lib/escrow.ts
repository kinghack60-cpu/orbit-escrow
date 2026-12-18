import {
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { CONTRACT_ID, NETWORK_PASSPHRASE, READ_SOURCE, RPC_URL } from './config';
import { toHex } from './format';
import { sign } from './wallet';

export const server = new rpc.Server(RPC_URL);
const contract = new Contract(CONTRACT_ID);

export type Status = 'AwaitingDeposit' | 'Funded' | 'Disputed' | 'Released' | 'Refunded';

export interface Order {
  id: number;
  workshop: string;
  customer: string;
  arbiter: string;
  token: string;
  deposit: bigint;
  deliveryDeadline: number;
  specHash: string;
  status: Status;
  stageCount: number;
  lastStageHash: string;
  disputeHash: string;
  createdAt: number;
}

export interface StageProof {
  index: number;
  imageHash: string;
  prevHash: string;
  postedAt: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = Record<string, any>;

const ZERO_HASH = '0'.repeat(64);

function statusOf(value: unknown): Status {
  const name = Array.isArray(value) ? String(value[0]) : String(value);
  return name as Status;
}

export function decodeOrder(raw: Raw): Order {
  return {
    id: Number(raw.id),
    workshop: String(raw.workshop),
    customer: String(raw.customer),
    arbiter: String(raw.arbiter),
    token: String(raw.token),
    deposit: BigInt(raw.deposit),
    deliveryDeadline: Number(raw.delivery_deadline),
    specHash: toHex(raw.spec_hash),
    status: statusOf(raw.status),
    stageCount: Number(raw.stage_count),
    lastStageHash: toHex(raw.last_stage_hash),
    disputeHash: toHex(raw.dispute_hash),
    createdAt: Number(raw.created_at),
  };
}

export function decodeStage(raw: Raw): StageProof {
  return {
    index: Number(raw.index),
    imageHash: toHex(raw.image_hash),
    prevHash: toHex(raw.prev_hash),
    postedAt: Number(raw.posted_at),
  };
}

// ---------------------------------------------------------------------------
// Argument builders
// ---------------------------------------------------------------------------

export const arg = {
  address: (value: string) => new Address(value).toScVal(),
  u64: (value: number | bigint) => nativeToScVal(BigInt(value), { type: 'u64' }),
  u32: (value: number) => nativeToScVal(value, { type: 'u32' }),
  i128: (value: number | bigint) => nativeToScVal(BigInt(value), { type: 'i128' }),
  bool: (value: boolean) => nativeToScVal(value, { type: 'bool' }),
  bytes32: (value: Uint8Array) => nativeToScVal(value, { type: 'bytes' }),
};

// ---------------------------------------------------------------------------
// Reads (simulated, never submitted - no wallet needed)
// ---------------------------------------------------------------------------

async function readRaw(method: string, args: xdr.ScVal[]): Promise<unknown> {
  const source = await server.getAccount(READ_SOURCE);
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(tx);
  if ('error' in simulation) {
    throw new Error(`${method} could not be simulated: ${String(simulation.error)}`);
  }
  if (!('result' in simulation) || !simulation.result) {
    throw new Error(`Simulation of ${method} returned nothing`);
  }
  return scValToNative(simulation.result.retval);
}

export async function fetchOrderCount(): Promise<number> {
  return Number(await readRaw('order_count', []));
}

export async function fetchOrder(id: number): Promise<Order | null> {
  try {
    return decodeOrder((await readRaw('get_order', [arg.u64(id)])) as Raw);
  } catch {
    return null;
  }
}

export async function fetchStage(id: number, index: number): Promise<StageProof | null> {
  try {
    return decodeStage((await readRaw('get_stage', [arg.u64(id), arg.u32(index)])) as Raw);
  } catch {
    return null;
  }
}

export async function fetchStages(id: number, count: number): Promise<StageProof[]> {
  const stages = await Promise.all(
    Array.from({ length: count }, (_, i) => fetchStage(id, i)),
  );
  return stages.filter((stage): stage is StageProof => stage !== null);
}

/** Every order on the contract, newest first. */
export async function fetchOrders(): Promise<Order[]> {
  const count = await fetchOrderCount();
  const ids = Array.from({ length: count }, (_, i) => count - i);
  const orders = await Promise.all(ids.map((id) => fetchOrder(id)));
  return orders.filter((order): order is Order => order !== null);
}

// ---------------------------------------------------------------------------
// Writes (prepared, signed in the wallet, submitted)
// ---------------------------------------------------------------------------

export interface TxResult {
  hash: string;
  retval: unknown;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function invoke(signer: string, method: string, args: xdr.ScVal[]): Promise<TxResult> {
  const account = await server.getAccount(signer);

  let tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(90)
    .build();

  tx = await server.prepareTransaction(tx);

  const signedXdr = await sign(tx.toXDR(), signer);
  const signed = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);

  const sent = await server.sendTransaction(signed);
  if (sent.status === 'ERROR') {
    throw new Error(`The network rejected ${method}: ${JSON.stringify(sent.errorResult ?? {})}`);
  }

  let result = await server.getTransaction(sent.hash);
  for (let attempt = 0; attempt < 30 && result.status === 'NOT_FOUND'; attempt++) {
    await sleep(1000);
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== 'SUCCESS') {
    throw new Error(`${method} did not succeed (${result.status.toLowerCase()})`);
  }

  return {
    hash: sent.hash,
    retval: result.returnValue ? scValToNative(result.returnValue) : undefined,
  };
}

export interface CreateOrderInput {
  workshop: string;
  customer: string;
  arbiter: string;
  token: string;
  depositStroops: bigint;
  deadlineUnix: number;
  specHash: Uint8Array;
}

export async function createOrder(signer: string, input: CreateOrderInput): Promise<TxResult> {
  return invoke(signer, 'create_order', [
    arg.address(input.workshop),
    arg.address(input.customer),
    arg.address(input.arbiter),
    arg.address(input.token),
    arg.i128(input.depositStroops),
    arg.u64(input.deadlineUnix),
    arg.bytes32(input.specHash),
  ]);
}

export const fund = (signer: string, id: number) => invoke(signer, 'fund', [arg.u64(id)]);

export const postStage = (signer: string, id: number, imageHash: Uint8Array) =>
  invoke(signer, 'post_stage', [arg.u64(id), arg.bytes32(imageHash)]);

export const confirmDelivery = (signer: string, id: number) =>
  invoke(signer, 'confirm_delivery', [arg.u64(id)]);

export const claimRefund = (signer: string, id: number) =>
  invoke(signer, 'claim_refund', [arg.u64(id)]);

export const raiseDispute = (signer: string, id: number, reasonHash: Uint8Array) =>
  invoke(signer, 'raise_dispute', [arg.u64(id), arg.address(signer), arg.bytes32(reasonHash)]);

export const resolveDispute = (signer: string, id: number, releaseToWorkshop: boolean) =>
  invoke(signer, 'resolve_dispute', [arg.u64(id), arg.bool(releaseToWorkshop)]);

export { ZERO_HASH };
