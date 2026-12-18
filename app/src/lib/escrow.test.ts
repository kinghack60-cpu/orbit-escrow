import { describe, expect, it, vi } from 'vitest';
import { scValToNative } from '@stellar/stellar-sdk';
import { arg, decodeOrder, decodeStage, ZERO_HASH } from './escrow';

// The wallet module talks to the Freighter extension, which does not exist in
// node. These tests only cover decoding and argument building, so a stub is
// enough and the real module is never loaded.
vi.mock('./wallet', () => ({
  sign: async () => {
    throw new Error('no wallet in unit tests');
  },
}));

describe('decodeOrder', () => {
  const raw = {
    id: 7,
    workshop: 'GWORK',
    customer: 'GCUST',
    arbiter: 'GARB',
    token: 'CTOKEN',
    deposit: 250_000000n,
    delivery_deadline: 1_800_000_000,
    spec_hash: new Uint8Array(32).fill(1),
    status: ['Funded'],
    stage_count: 2,
    last_stage_hash: new Uint8Array(32).fill(2),
    dispute_hash: new Uint8Array(32),
    created_at: 1_799_000_000,
  };

  it('maps the contract fields onto the app type', () => {
    const order = decodeOrder(raw);
    expect(order.id).toBe(7);
    expect(order.deposit).toBe(250_000000n);
    expect(order.status).toBe('Funded');
    expect(order.stageCount).toBe(2);
    expect(order.deliveryDeadline).toBe(1_800_000_000);
    expect(order.specHash).toBe('01'.repeat(32));
    expect(order.disputeHash).toBe(ZERO_HASH);
  });

  it('accepts a plain string status as well as the enum array', () => {
    expect(decodeOrder({ ...raw, status: 'Released' }).status).toBe('Released');
  });
});

describe('decodeStage', () => {
  it('maps a stage proof', () => {
    const stage = decodeStage({
      index: 1,
      image_hash: new Uint8Array(32).fill(9),
      prev_hash: new Uint8Array(32).fill(8),
      posted_at: 1_799_500_000,
    });
    expect(stage.index).toBe(1);
    expect(stage.imageHash).toBe('09'.repeat(32));
    expect(stage.prevHash).toBe('08'.repeat(32));
    expect(stage.postedAt).toBe(1_799_500_000);
  });
});

describe('argument builders', () => {
  it('tags every value with the type the contract expects', () => {
    expect(arg.address('GALMXGR2V4EICVQHZZ75CQSYG56VJKJULYU2U4GHR4L33OSAMZZ3XBYX').type).toBe(
      'scvAddress',
    );
    expect(arg.u64(5).type).toBe('scvU64');
    expect(arg.u32(5).type).toBe('scvU32');
    expect(arg.i128(5).type).toBe('scvI128');
    expect(arg.bool(true).type).toBe('scvBool');
    expect(arg.bytes32(new Uint8Array(32)).type).toBe('scvBytes');
  });

  it('keeps stroop precision beyond what a double can hold', () => {
    const huge = 9_007_199_254_740_993n;
    expect(scValToNative(arg.i128(huge))).toBe(huge);
  });
});
