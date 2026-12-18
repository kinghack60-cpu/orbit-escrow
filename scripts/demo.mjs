#!/usr/bin/env node
/**
 * Orbit Escrow - live end-to-end demo on Stellar testnet.
 *
 * Runs three complete lifecycles against the deployed contract:
 *   1. happy path  - fund, three stage proofs, customer confirms, deposit released
 *   2. refund      - deadline passes with nothing delivered, customer reclaims
 *   3. dispute     - customer disputes, arbiter resolves back to the customer
 *
 * Every step is a real transaction. The script prints the hash of each one.
 *
 * Usage:  npm run demo            (all three scenarios, ~90s because of the wait)
 *         npm run demo -- --fast  (skips the refund wait)
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import {
  rpc, Contract, Keypair, TransactionBuilder, Networks,
  nativeToScVal, scValToNative, Address, BASE_FEE, xdr,
} from '@stellar/stellar-sdk';

const RPC_URL = process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
const NETWORK = process.env.NETWORK_PASSPHRASE || Networks.TESTNET;
const EXPLORER = 'https://stellar.expert/explorer/testnet';

const FAST = process.argv.includes('--fast');
const scenarioArg = process.argv.find((a) => a.startsWith('--scenario='));
const SCENARIO = scenarioArg ? scenarioArg.split('=')[1] : 'all';
const STROOPS = 10_000_000n; // 1 XLM
const DEPOSIT = 25n * STROOPS; // 25 XLM

const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') });

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

async function loadConfig() {
  const fromEnv = {
    contractId: process.env.CONTRACT_ID,
    tokenId: process.env.TOKEN_CONTRACT_ID,
  };
  if (fromEnv.contractId && fromEnv.tokenId) return fromEnv;

  try {
    const raw = await readFile(new URL('../deployments/testnet.json', import.meta.url), 'utf8');
    const saved = JSON.parse(raw);
    return {
      contractId: fromEnv.contractId || saved.contractId,
      tokenId: fromEnv.tokenId || saved.tokenId,
    };
  } catch {
    throw new Error(
      'No contract configured. Copy .env.example to .env and set CONTRACT_ID and TOKEN_CONTRACT_ID.',
    );
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const log = (...args) => console.log(...args);
const rule = (title) => log(`\n${'='.repeat(66)}\n${title}\n${'='.repeat(66)}`);

function txLink(hash) {
  return `${EXPLORER}/tx/${hash}`;
}

function sha256(input) {
  return createHash('sha256').update(input).digest();
}

function bytes32(buf) {
  return xdr.ScVal.scvBytes(buf);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fundAccount(publicKey) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
      if (res.ok) return;
      const body = await res.text();
      if (body.includes('already funded')) return;
      throw new Error(`friendbot ${res.status}: ${body.slice(0, 200)}`);
    } catch (err) {
      if (attempt === 3) throw err;
      await sleep(1500);
    }
  }
}

async function waitForAccount(publicKey) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      return await server.getAccount(publicKey);
    } catch {
      await sleep(1000);
    }
  }
  throw new Error(`account ${publicKey} never appeared on testnet`);
}

/** Sign, submit and wait for a contract invocation. Returns { hash, returnValue }. */
async function invoke(kp, method, ...args) {
  const account = await server.getAccount(kp.publicKey());
  const contract = new Contract(CONFIG.contractId);

  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  tx = await server.prepareTransaction(tx);
  tx.sign(kp);

  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') {
    throw new Error(`${method} rejected: ${JSON.stringify(sent.errorResult ?? sent)}`);
  }

  let result = await server.getTransaction(sent.hash);
  for (let i = 0; i < 40 && result.status === 'NOT_FOUND'; i++) {
    await sleep(1000);
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== 'SUCCESS') {
    throw new Error(`${method} failed on chain: ${result.status}`);
  }

  log(`  ${method.padEnd(17)} tx ${sent.hash}`);
  return { hash: sent.hash, returnValue: result.returnValue };
}

/** Read-only call: simulate and decode. */
async function read(method, ...args) {
  const source = await server.getAccount(CONFIG.demoSource);
  const contract = new Contract(CONFIG.contractId);
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!sim.result) throw new Error(`read ${method} failed: ${JSON.stringify(sim.error)}`);
  return scValToNative(sim.result.retval);
}

const addr = (a) => new Address(a).toScVal();
const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
const u32 = (n) => nativeToScVal(n, { type: 'u32' });
const i128 = (n) => nativeToScVal(BigInt(n), { type: 'i128' });
const bool = (b) => nativeToScVal(b, { type: 'bool' });

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

async function happyPath(parties) {
  rule('1. Happy path - deposit held, production proven, deposit released');
  const { workshop, customer, arbiter } = parties;

  const spec = JSON.stringify({
    item: 'Reception desk, 3.2m, oak veneer with black steel base',
    quotedEgp: 96000,
    depositEgp: 24000,
  });
  const specHash = sha256(spec);

  const created = await invoke(
    workshop, 'create_order',
    addr(workshop.publicKey()), addr(customer.publicKey()), addr(arbiter.publicKey()),
    addr(CONFIG.tokenId), i128(DEPOSIT), u64(nowSeconds() + 14 * 86_400), bytes32(specHash),
  );
  const orderId = Number(scValToNative(created.returnValue));
  log(`  order #${orderId} opened, deposit 25 XLM, spec hash ${specHash.toString('hex').slice(0, 16)}...`);

  await invoke(customer, 'fund', u64(orderId));
  log(`  contract holds ${Number(await read('escrowed', u64(orderId))) / 1e7} XLM`);

  let prev = '00'.repeat(32);
  for (const stage of ['frame welded', 'veneer pressed', 'finished and crated']) {
    const imageHash = sha256(`${specHash.toString('hex')}|${stage}|${prev}`);
    const posted = await invoke(workshop, 'post_stage', u64(orderId), bytes32(imageHash));
    log(`  stage ${Number(scValToNative(posted.returnValue))} "${stage}" chained to ${prev.slice(0, 12)}...`);
    prev = imageHash.toString('hex');
  }

  await invoke(customer, 'confirm_delivery', u64(orderId));

  const order = await read('get_order', u64(orderId));
  log(`  final status: ${order.status}, escrowed now ${Number(await read('escrowed', u64(orderId)))}`);
  return { orderId, specHash: specHash.toString('hex'), lastStage: prev };
}

async function refundPath(parties) {
  rule('2. Deadline passes - customer reclaims the deposit');
  const { workshop, customer, arbiter } = parties;

  // The order is opened with a 30 second delivery deadline so the demo can
  // actually wait for it to pass instead of pretending.
  const deadline = nowSeconds() + (FAST ? 0 : 30);
  const created = await invoke(
    workshop, 'create_order',
    addr(workshop.publicKey()), addr(customer.publicKey()), addr(arbiter.publicKey()),
    addr(CONFIG.tokenId), i128(DEPOSIT), u64(deadline + 5), bytes32(sha256('bookcase spec')),
  );
  const orderId = Number(scValToNative(created.returnValue));
  await invoke(customer, 'fund', u64(orderId));

  const wait = deadline + 12 - nowSeconds();
  if (wait > 0) {
    log(`  waiting ${wait}s for the delivery deadline to pass...`);
    await sleep(wait * 1000);
  }

  await invoke(customer, 'claim_refund', u64(orderId));
  const order = await read('get_order', u64(orderId));
  log(`  final status: ${order.status}`);
  return { orderId };
}

async function disputePath(parties) {
  rule('3. Dispute - money frozen, arbiter decides');
  const { workshop, customer, arbiter } = parties;

  const created = await invoke(
    workshop, 'create_order',
    addr(workshop.publicKey()), addr(customer.publicKey()), addr(arbiter.publicKey()),
    addr(CONFIG.tokenId), i128(DEPOSIT), u64(nowSeconds() + 10 * 86_400), bytes32(sha256('meeting table spec')),
  );
  const orderId = Number(scValToNative(created.returnValue));

  await invoke(customer, 'fund', u64(orderId));
  await invoke(workshop, 'post_stage', u64(orderId), bytes32(sha256('stage one')));

  await invoke(customer, 'raise_dispute', u64(orderId), addr(customer.publicKey()), bytes32(sha256('wrong veneer colour')));
  log(`  funds frozen: escrowed ${Number(await read('escrowed', u64(orderId))) / 1e7} XLM`);

  await invoke(arbiter, 'resolve_dispute', u64(orderId), bool(false));
  const order = await read('get_order', u64(orderId));
  log(`  arbiter resolved to customer, final status: ${order.status}`);
  return { orderId };
}

async function openPath(parties) {
  rule('4. Left open on purpose - a live escrow to act on in the app');
  const { workshop, customer, arbiter } = parties;

  const created = await invoke(
    workshop, 'create_order',
    addr(workshop.publicKey()), addr(customer.publicKey()), addr(arbiter.publicKey()),
    addr(CONFIG.tokenId), i128(DEPOSIT), u64(nowSeconds() + 21 * 86_400), bytes32(sha256('boardroom table, 8 seats')),
  );
  const orderId = Number(scValToNative(created.returnValue));
  await invoke(customer, 'fund', u64(orderId));
  await invoke(workshop, 'post_stage', u64(orderId), bytes32(sha256('frame assembled')));

  log(`  order #${orderId} stays funded: 25 XLM in escrow, 1 stage proof on chain`);
  log(`  workshop ${workshop.publicKey()}`);
  log(`  customer ${customer.publicKey()}`);
  return { orderId };
}

// ---------------------------------------------------------------------------

let CONFIG;

async function main() {
  CONFIG = await loadConfig();
  log(`Orbit Escrow demo`);
  log(`  contract ${CONFIG.contractId}`);
  log(`  token    ${CONFIG.tokenId} (native XLM on testnet)`);
  log(`  rpc      ${RPC_URL}`);

  rule('Funding three fresh testnet accounts');
  const workshop = Keypair.random();
  const customer = Keypair.random();
  const arbiter = Keypair.random();
  for (const [name, kp] of [['workshop', workshop], ['customer', customer], ['arbiter', arbiter]]) {
    await fundAccount(kp.publicKey());
    await waitForAccount(kp.publicKey());
    log(`  ${name.padEnd(9)} ${kp.publicKey()}`);
  }
  CONFIG.demoSource = customer.publicKey();

  const parties = { workshop, customer, arbiter };
  const started = nowSeconds();
  const orders = {};

  if (SCENARIO === 'all' || SCENARIO === 'happy') {
    orders.happyPath = (await happyPath(parties)).orderId;
  }
  if (SCENARIO === 'all' || SCENARIO === 'refund') {
    orders.refund = (await refundPath(parties)).orderId;
  }
  if (SCENARIO === 'all' || SCENARIO === 'dispute') {
    orders.dispute = (await disputePath(parties)).orderId;
  }
  if (SCENARIO === 'all' || SCENARIO === 'open') {
    orders.open = (await openPath(parties)).orderId;
  }

  rule('Done - every step above is a real testnet transaction');
  if (orders.happyPath !== undefined) log(`  order #${orders.happyPath}  released after 3 stage proofs`);
  if (orders.refund !== undefined) log(`  order #${orders.refund}  refunded after the deadline`);
  if (orders.dispute !== undefined) log(`  order #${orders.dispute}  resolved by the arbiter`);
  if (orders.open !== undefined) log(`  order #${orders.open}  left open with the deposit in escrow`);
  log(`  total orders on this contract: ${await read('order_count')}`);
  log(`  explorer: ${EXPLORER}/contract/${CONFIG.contractId}`);

  // Merge into the run log so a scenario-by-scenario run still leaves one record.
  const runFile = new URL('../deployments/testnet-run.json', import.meta.url);
  let record = { contractId: CONFIG.contractId, tokenId: CONFIG.tokenId, network: 'testnet', orders: {} };
  try {
    record = JSON.parse(await readFile(runFile, 'utf8'));
    record.orders = record.orders || {};
  } catch {
    /* first run */
  }
  record.contractId = CONFIG.contractId;
  record.tokenId = CONFIG.tokenId;
  record.lastRunAt = new Date().toISOString();
  record.lastRunSeconds = nowSeconds() - started;
  record.accounts = {
    workshop: workshop.publicKey(),
    customer: customer.publicKey(),
    arbiter: arbiter.publicKey(),
  };
  Object.assign(record.orders, orders);

  await mkdir(new URL('../deployments', import.meta.url), { recursive: true });
  await writeFile(runFile, `${JSON.stringify(record, null, 2)}\n`);
  log(`\n  wrote deployments/testnet-run.json`);
}

main().catch((err) => {
  console.error(`\nDemo failed: ${err.message}`);
  process.exit(1);
});
