#!/usr/bin/env node
/**
 * Build the contract and deploy it to testnet with the Stellar CLI.
 *
 *   npm run deploy                     uses STELLAR_SECRET from .env
 *   npm run deploy -- --source my-key  uses a key saved in the Stellar CLI
 *
 * Writes deployments/testnet.json so the app and the demo pick the new contract up.
 */
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const NETWORK = process.env.STELLAR_NETWORK || 'testnet';
const WASM = 'target/wasm32v1-none/release/orbit_escrow.wasm';
const TOKEN =
  process.env.TOKEN_CONTRACT_ID || 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

function sourceArg() {
  const index = process.argv.indexOf('--source');
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1];
  if (process.env.STELLAR_SECRET) return process.env.STELLAR_SECRET;
  throw new Error('Pass --source <stellar-cli key name> or set STELLAR_SECRET in .env');
}

function run(args) {
  return execFileSync('stellar', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

const source = sourceArg();

console.log('Building the contract...');
run(['contract', 'build']);

console.log(`Deploying to ${NETWORK}...`);
const output = run(['contract', 'deploy', '--wasm', WASM, '--source', source, '--network', NETWORK]);

const contractId = output.match(/C[A-Z2-7]{55}/)?.[0];
const deployTx = output.match(/tx\/([0-9a-f]{64})/)?.[1];
if (!contractId) throw new Error(`Could not read the contract id from:\n${output}`);

const wasmHash = createHash('sha256').update(await readFile(WASM)).digest('hex');

let existing = {};
try {
  existing = JSON.parse(await readFile('deployments/testnet.json', 'utf8'));
} catch {
  /* first deploy */
}

const record = {
  ...existing,
  network: NETWORK,
  contractId,
  tokenId: TOKEN,
  wasmHash,
  deployTx,
  deployedAt: new Date().toISOString(),
};

await mkdir('deployments', { recursive: true });
await writeFile('deployments/testnet.json', `${JSON.stringify(record, null, 2)}\n`);

console.log(`\nContract ${contractId}`);
console.log(`Explorer https://stellar.expert/explorer/testnet/contract/${contractId}`);
console.log('Wrote deployments/testnet.json');
