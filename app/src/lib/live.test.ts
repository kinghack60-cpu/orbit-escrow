/**
 * The write path, against real testnet.
 *
 * These tests build, sign, submit and confirm real transactions with the same
 * client code the app uses. Only the Freighter call is replaced: `sign` is
 * mocked to sign with a throwaway keypair, because the extension cannot run in
 * node. Everything after that - prepareTransaction, sendTransaction, polling
 * for the result, decoding the return value - is the production path.
 *
 * They are opt-in because they need the network, two funded testnet accounts
 * and about a minute: ORBIT_LIVE=1 npm test --workspace app
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { TOKEN_ID } from './config';
import {
  confirmDelivery,
  createOrder,
  fetchOrder,
  fetchStages,
  fund,
  postStage,
  server,
} from './escrow';

const live = process.env.ORBIT_LIVE === '1';
const state = vi.hoisted(() => ({ secret: '' }));

vi.mock('./wallet', () => ({
  sign: async (xdr: string) => {
    const { Keypair, Networks, TransactionBuilder } = await import('@stellar/stellar-sdk');
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
    tx.sign(Keypair.fromSecret(state.secret));
    return tx.toXDR();
  },
}));

async function friendbot(publicKey: string) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
    if (res.ok) break;
    const body = await res.text();
    if (body.includes('already funded')) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      return await server.getAccount(publicKey);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`${publicKey} never showed up on testnet`);
}

describe.skipIf(!live)('live testnet write path', () => {
  it(
    'opens an order, funds it, posts two stage proofs and releases the deposit',
    async () => {
      const workshop = Keypair.random();
      const customer = Keypair.random();
      const arbiter = Keypair.random();
      await friendbot(workshop.publicKey());
      await friendbot(customer.publicKey());

      state.secret = workshop.secret();
      const created = await createOrder(workshop.publicKey(), {
        workshop: workshop.publicKey(),
        customer: customer.publicKey(),
        arbiter: arbiter.publicKey(),
        token: TOKEN_ID,
        depositStroops: 25_0000000n,
        deadlineUnix: Math.floor(Date.now() / 1000) + 14 * 86400,
        specHash: randomBytes(32),
      });
      const id = Number(created.retval);
      console.log('create_order', id, created.hash);
      expect(id).toBeGreaterThan(0);

      state.secret = customer.secret();
      const funded = await fund(customer.publicKey(), id);
      console.log('fund', funded.hash);

      state.secret = workshop.secret();
      const first = randomBytes(32);
      const second = randomBytes(32);
      const stage0 = await postStage(workshop.publicKey(), id, first);
      const stage1 = await postStage(workshop.publicKey(), id, second);
      console.log('post_stage 0', stage0.hash);
      console.log('post_stage 1', stage1.hash);

      const fundedOrder = await fetchOrder(id);
      expect(fundedOrder?.status).toBe('Funded');
      expect(fundedOrder?.stageCount).toBe(2);

      state.secret = customer.secret();
      const released = await confirmDelivery(customer.publicKey(), id);
      console.log('confirm_delivery', released.hash);

      const closed = await fetchOrder(id);
      expect(closed?.status).toBe('Released');

      const stages = await fetchStages(id, 2);
      expect(stages).toHaveLength(2);
      expect(stages[1].prevHash).toBe(stages[0].imageHash);
      expect(stages[0].prevHash).toBe('0'.repeat(64));
    },
    240_000,
  );
});
