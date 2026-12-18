#!/usr/bin/env node
/**
 * Records docs/demo.gif: the real app, reading the real contract on testnet,
 * while a real order moves from opened to funded to two stage proofs to
 * released.
 *
 * The browser part is puppeteer driving a local `vite preview` of app/dist.
 * The chain part signs with throwaway testnet keypairs, the same way
 * scripts/demo.mjs does. Nothing is faked: every frame is a screenshot of the
 * app after it re-read the contract.
 *
 *   npm run build && node scripts/record-demo.mjs
 *
 * Frames land in /tmp/orbit-frames with a frames.json holding the captions.
 * Turn them into the gif with the ffmpeg line in docs/demo.md.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import {
  rpc, Contract, Keypair, TransactionBuilder, Networks,
  nativeToScVal, scValToNative, Address, BASE_FEE,
} from '@stellar/stellar-sdk';

const OUT = process.env.FRAME_DIR || '/tmp/orbit-frames';
const PORT = 4173;
const VIEW = { width: 1280, height: 940 };
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const deployments = JSON.parse(await readFile(new URL('../deployments/testnet.json', import.meta.url)));
const RPC_URL = deployments.rpcUrl;
const NETWORK = deployments.networkPassphrase;
const server = new rpc.Server(RPC_URL);
const contract = new Contract(deployments.contractId);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function friendbot(publicKey) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
    if (res.ok) break;
    const body = await res.text();
    if (body.includes('already funded')) break;
    await sleep(1500);
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      return await server.getAccount(publicKey);
    } catch {
      await sleep(1000);
    }
  }
  throw new Error(`${publicKey} never appeared on testnet`);
}

async function invoke(kp, method, ...args) {
  const account = await server.getAccount(kp.publicKey());
  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(method, ...args))
    .setTimeout(90)
    .build();
  tx = await server.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`${method}: ${JSON.stringify(sent.errorResult ?? {})}`);
  let result = await server.getTransaction(sent.hash);
  for (let i = 0; i < 40 && result.status === 'NOT_FOUND'; i++) {
    await sleep(1000);
    result = await server.getTransaction(sent.hash);
  }
  if (result.status !== 'SUCCESS') throw new Error(`${method} ended as ${result.status}`);
  return { hash: sent.hash, retval: result.returnValue };
}

const bytes32 = (buf) => nativeToScVal(buf, { type: 'bytes' });
const u64 = (n) => nativeToScVal(BigInt(n), { type: 'u64' });
const i128 = (n) => nativeToScVal(BigInt(n), { type: 'i128' });
const addr = (a) => new Address(a).toScVal();

const server_ = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
  cwd: new URL('../app', import.meta.url).pathname,
  stdio: 'ignore',
});
await sleep(3000);

const frames = [];
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', `--window-size=${VIEW.width},${VIEW.height}`],
  defaultViewport: { ...VIEW, deviceScaleFactor: 1 },
});

try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.waitForSelector('.order-list', { timeout: 60000 });

  const click = async (text) => {
    const [button] = await page.$$(`xpath/.//button[contains(., "${text}")]`);
    if (button) await button.click();
  };

  const shot = async (caption, detail, hash) => {
    await sleep(1200);
    const file = `${OUT}/frame-${String(frames.length).padStart(2, '0')}.png`;
    await page.screenshot({ path: file, clip: { x: 0, y: 0, ...VIEW } });
    frames.push({ file, caption, detail, hash });
    log(`frame ${frames.length - 1}: ${caption}`);
  };

  const refresh = async () => {
    await click('Refresh');
    await sleep(2500);
  };

  // The heading is uppercased by css, so innerText is not usable here.
  const waitDetail = async (id) => {
    await page.waitForFunction(
      (i) => {
        const heading = document.querySelector('.detail h2');
        return !!heading && (heading.textContent || '').includes(`#${i}`);
      },
      { timeout: 20000 },
      id,
    );
  };

  const selectOrder = async (id) => {
    const clicked = await page.evaluate((wanted) => {
      const card = [...document.querySelectorAll('.order-card')].find(
        (el) => el.querySelector('.order-id')?.textContent?.trim() === `#${wanted}`,
      );
      if (!card) return false;
      card.click();
      return true;
    }, id);
    if (!clicked) log(`could not find the card for order ${id}`);
    await sleep(2000);
    const heading = await page.evaluate(
      () => document.querySelector('.detail h2')?.textContent ?? 'none',
    );
    log(`detail shows: ${heading}`);
  };

  const waitStatus = async (text) => {
    try {
      await page.waitForFunction(
        (t) => document.body.innerText.includes(t),
        { timeout: 20000 },
        text,
      );
    } catch (error) {
      const body = await page.evaluate(() => document.body.innerText);
      console.error(`waiting for "${text}" timed out. Page says:\n${body}`);
      throw error;
    }
  };

  // --- the order -----------------------------------------------------------
  const workshop = Keypair.random();
  const customer = Keypair.random();
  const arbiter = Keypair.random();
  await friendbot(workshop.publicKey());
  await friendbot(customer.publicKey());

  const spec = 'Quotation 2026-041: 6 workstations, oak veneer, delivery to Nasr City';
  const created = await invoke(
    workshop,
    'create_order',
    addr(workshop.publicKey()),
    addr(customer.publicKey()),
    addr(arbiter.publicKey()),
    addr(deployments.tokenId),
    i128(25_0000000n),
    u64(Math.floor(Date.now() / 1000) + 21 * 86400),
    bytes32(createHash('sha256').update(spec).digest()),
  );
  const orderId = Number(scValToNative(created.retval));
  log('order', orderId, created.hash);

  await refresh();
  await selectOrder(orderId);
  await waitDetail(orderId);
  await shot(
    'A workshop opens an order: 25 XLM deposit, a 21 day deadline, an arbiter both sides named.',
    `create_order · ${created.hash.slice(0, 16)}…`,
    created.hash,
  );

  // --- funded --------------------------------------------------------------
  const funded = await invoke(customer, 'fund', u64(orderId));
  await refresh();
  await waitStatus('Deposit funded into escrow');
  await shot(
    'The customer pays the deposit into the contract, not to the workshop.',
    `fund · ${funded.hash.slice(0, 16)}…`,
    funded.hash,
  );

  // --- stage proofs --------------------------------------------------------
  const photoA = randomBytes(32);
  const stage0 = await invoke(workshop, 'post_stage', u64(orderId), bytes32(photoA));
  await refresh();
  await waitStatus('Stage 1 proof');
  await shot(
    'Stage 1: the workshop posts sha256 of the photo. The chain starts at zero.',
    `post_stage(0) · ${stage0.hash.slice(0, 16)}…`,
    stage0.hash,
  );

  const photoB = randomBytes(32);
  const stage1 = await invoke(workshop, 'post_stage', u64(orderId), bytes32(photoB));
  await refresh();
  await waitStatus('Stage 2 proof');
  await shot(
    'Stage 2 carries the hash of stage 1, so nothing can be inserted or rewritten behind it.',
    `post_stage(1) · ${stage1.hash.slice(0, 16)}…`,
    stage1.hash,
  );

  // --- release -------------------------------------------------------------
  const released = await invoke(customer, 'confirm_delivery', u64(orderId));
  await refresh();
  await waitStatus('deposit released to the workshop');
  await shot(
    'The customer confirms delivery. The contract pays the workshop. Nobody had to trust anybody.',
    `confirm_delivery · ${released.hash.slice(0, 16)}…`,
    released.hash,
  );

  await writeFile(`${OUT}/frames.json`, JSON.stringify({ orderId, frames }, null, 2));
  log(`\n${frames.length} frames in ${OUT}`);
} finally {
  await browser.close();
  server_.kill('SIGKILL');
}
