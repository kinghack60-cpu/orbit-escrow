# Orbit Escrow

**Deposit escrow for made-to-order furniture, built on Stellar with Soroban.**

![Orbit Escrow](docs/screenshot.png)

A workshop that builds to order asks for a deposit before it buys material. The customer pays it
and hopes the piece shows up. Orbit Escrow moves that deposit into a contract instead: the workshop
proves each production stage with a photo hash chained to the one before it, the customer releases
the money when the piece is delivered, and if the delivery date passes with nothing delivered the
customer takes the deposit back. Either side can freeze the money with a dispute, and the arbiter
they named at the start decides where it goes.

Built for **Stellar Hacks: Full Orbit**, using a real Egyptian office-furniture factory as the
reference user.

---

## Live on testnet

| | |
|---|---|
| Contract | [`CDQ7KKYWT3FF7QSQWYKAAXWYY42G77MX7CWSYO663KNU5GZ7THUXJ5UO`](https://stellar.expert/explorer/testnet/contract/CDQ7KKYWT3FF7QSQWYKAAXWYY42G77MX7CWSYO663KNU5GZ7THUXJ5UO) |
| Wasm hash | `782ff981a8026b393827402bd0dd56e05f3871a89780619a92a59217cbb8339f` (14,084 bytes) |
| Deploy tx | [`26a7558d94fcc282243a581797b2b687836279ea0934da803af66ad96f2c40c5`](https://stellar.expert/explorer/testnet/tx/26a7558d94fcc282243a581797b2b687836279ea0934da803af66ad96f2c40c5) |
| Deposit asset | native XLM asset contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Network | testnet (`Test SDF Network ; September 2015`) |

Four orders are live on this contract from the demo run described below. Order #4 is deliberately
left open with 25 XLM in escrow so the app has something to act on.

## How it works

```
                          create_order  (workshop)
                                |
                        AwaitingDeposit
                                |
                          fund  (customer pays the deposit into the contract)
                                |
                             Funded  <---- post_stage  (workshop, repeatable)
                            /      \
      confirm_delivery     /        \     claim_refund
      (customer, needs    /          \    (customer, only after delivery_deadline)
       >= 1 stage proof) /            \
                     Released        Refunded

      Funded --raise_dispute (customer or workshop)--> Disputed
      Disputed --resolve_dispute (arbiter)--> Released | Refunded
```

The contract never holds a party's key and never decides anything by itself. It enforces the order
of operations: no release without a stage proof, no refund before the deadline, no release while a
dispute is open, no dispute from someone who is not a party.

### The stage hash chain

Every `post_stage` call stores `sha256(photo)` together with the hash of the previous stage, and the
contract keeps `last_stage_hash` on the order. Stage *n* can only be appended to stage *n-1*, so
production evidence cannot be inserted, reordered or back-filled later: changing one photo breaks
every hash after it. The app recomputes the chain from chain state and prints either
"hash chain verified" or "chain broken".

Photos stay with the parties. Only 32 bytes per stage go on chain, which keeps the deposit cheap and
the customer's images private.

### Why this use case

Made-to-order furniture runs on deposits: 20-30% up front buys the material. Today that deposit
moves over WhatsApp and a bank transfer, and both sides carry the risk. The customer's risk is
obvious. The workshop's risk is the customer who changes their mind after the veneer is cut. Escrow
with a deadline and a named arbiter is the deal both sides already want, written down and enforced.

## Contract interface

| Function | Who calls it | What it does |
|---|---|---|
| `create_order(workshop, customer, arbiter, token, deposit, deadline, spec_hash)` | workshop | Opens an order, returns the order id |
| `fund(order_id)` | customer | Transfers the deposit from the customer into the contract |
| `post_stage(order_id, image_hash)` | workshop | Appends a chained stage proof, returns its index |
| `confirm_delivery(order_id)` | customer | Releases the deposit to the workshop (needs at least one stage proof) |
| `claim_refund(order_id)` | customer | Returns the deposit after the deadline has passed |
| `raise_dispute(order_id, raised_by, reason_hash)` | customer or workshop | Freezes the money |
| `resolve_dispute(order_id, release_to_workshop)` | arbiter | Sends the deposit to the chosen side |
| `get_order`, `get_stage`, `stage_count`, `order_count`, `orders_by_customer`, `orders_by_workshop`, `escrowed`, `version` | anyone | Read-only views |

Errors are typed (`OrderNotFound`, `WrongStatus`, `DeadlinePassed`, `DeadlineNotPassed`,
`NoStagesPosted`, `NotAParty`, `InvalidAmount`, `InvalidDeadline`, `InvalidParties`), and every state
change emits an event.

## How to run

### Prerequisites

- Rust with the `wasm32v1-none` target: `rustup target add wasm32v1-none`
- Stellar CLI 30.x (only needed to build or deploy the contract)
- Node 20 or newer

### The app

```bash
npm install
npm run dev          # http://localhost:5173
```

The app reads every order straight from testnet, so it shows live data with no wallet connected.
To act on an order, install [Freighter](https://freighter.app), switch it to testnet and press
Connect. Buttons appear only for the role your address holds on the selected order.

### The full lifecycle demo

```bash
npm run demo
```

Creates three fresh funded testnet accounts and runs four scenarios against the deployed contract,
printing a transaction hash for every step:

1. happy path: fund, three stage proofs, customer confirms, deposit released
2. refund: the deadline passes with nothing delivered, the customer reclaims the deposit
3. dispute: the customer disputes, the arbiter resolves back to the customer
4. an order left open with the deposit still in escrow

It takes about two minutes because the refund scenario waits out a real 30 second delivery deadline.
`npm run demo -- --scenario=happy` runs one scenario, `--fast` skips the wait, and the run is
recorded in `deployments/testnet-run.json`.

### Tests

```bash
cargo test --manifest-path contracts/escrow/Cargo.toml
```

15 tests, all against the real Soroban host: happy path, refund window, dispute freeze, arbiter
resolution in both directions, double funding, funding after the deadline, creation validation,
hash chain integrity, missing stage proof, missing signature, non-party disputes, closed orders,
order indexes and unknown ids.

### Build and deploy

```bash
npm run build:contract            # stellar contract build
npm run deploy -- --source mykey  # or set STELLAR_SECRET in .env
```

`npm run deploy` writes `deployments/testnet.json`, which the app and the demo both read.

## Transactions from the demo run

Every hash below is a real testnet transaction, in order.

| Scenario | Step | Transaction |
|---|---|---|
| deploy | contract deployed | [`26a7558d…c40c5`](https://stellar.expert/explorer/testnet/tx/26a7558d94fcc282243a581797b2b687836279ea0934da803af66ad96f2c40c5) |
| 1 happy path | create order #1 | [`ac93574b…aa3e8d`](https://stellar.expert/explorer/testnet/tx/ac93574b1c5ee120fa11cbdc0433c0059c1e07311e5213ed8b20b1bb01aa3e8d) |
| 1 happy path | fund 25 XLM | [`0ae967c3…ce5e5e`](https://stellar.expert/explorer/testnet/tx/0ae967c380e03179c559865b893d3894c0c8606059f2d0f951e992454cea5e5e) |
| 1 happy path | stage 0 proof | [`c27d2bc9…c036f5`](https://stellar.expert/explorer/testnet/tx/c27d2bc949f1dcca6f2e969479e99d793365cb80a484bf96ec440501d7c036f5) |
| 1 happy path | stage 1 proof | [`3b62bd1d…47dbd4`](https://stellar.expert/explorer/testnet/tx/3b62bd1d06caf9657ae888b61c29e7cb334006c7533a7c0cc9a5dfb72447dbd4) |
| 1 happy path | stage 2 proof | [`c6f09edd…dd32d9`](https://stellar.expert/explorer/testnet/tx/c6f09eddc4aea6be3904a928ac6601b62a672ecb1af9b9685f9013d270dd32d9) |
| 1 happy path | confirm delivery, release | [`d4d444ef…7f7d39`](https://stellar.expert/explorer/testnet/tx/d4d444ef205c517b4fad0f09929f81f6e7c0c1e80ce93b97fe785f7fb47f7d39) |
| 2 refund | create order #2 (30s deadline) | [`9c2c6318…0192e2`](https://stellar.expert/explorer/testnet/tx/9c2c6318507449c8d3b091ab1f2bba78232f26f414ab2cd92f667dc8080192e2) |
| 2 refund | fund | [`bfc6e6bd…5ed0e8`](https://stellar.expert/explorer/testnet/tx/bfc6e6bdb71d213bbdf79bea80329955a35f7809f804898e3fbfbfef2f5ed0e8) |
| 2 refund | claim refund | [`e6407b89…689e0d`](https://stellar.expert/explorer/testnet/tx/e6407b89da9572ec8ce4e6e3615585e435ad9b69955f8376f9e14c4610689e0d) |
| 3 dispute | create order #3 | [`9ea9af52…2ecd05`](https://stellar.expert/explorer/testnet/tx/9ea9af52185c1d375297cb0f90f357602d33fb3ff936e309bb3ba8f59d2ecd05) |
| 3 dispute | fund | [`63665522…d65f77`](https://stellar.expert/explorer/testnet/tx/63665522c23d1fe6ea912b2c9485aacfb69ec3ebbc8657f0d8ed1d6bc4d65f77) |
| 3 dispute | stage proof | [`e10c99e8…b0d074`](https://stellar.expert/explorer/testnet/tx/e10c99e8dfa770798d09983447df35b07bc90f4a26d220c5b741addaceb0d074) |
| 3 dispute | raise dispute | [`07915788…437a4b`](https://stellar.expert/explorer/testnet/tx/07915788d51c62063df93d14802c923830a2f5559914bcc1ae37690286437a4b) |
| 3 dispute | arbiter refunds | [`328219f9…dcb7b6`](https://stellar.expert/explorer/testnet/tx/328219f97b0f0213b2b6b17fdf37d90cae4d77e4d8c167408fd3ba2b5dc7b6cd) |
| 4 open | create order #4 | [`a4173d25…83c4a3`](https://stellar.expert/explorer/testnet/tx/a4173d25dd268335c20ea14d80189f0126d6876acdd5e3ab090814c2a383c4a3) |
| 4 open | fund 25 XLM | [`c2897a79…6ab249`](https://stellar.expert/explorer/testnet/tx/c2897a793ff02b6661ef0f64e60ccb7b31958963adc1a5d443a1cb0476ab2499) |
| 4 open | stage proof | [`2a63d6a2…78704c`](https://stellar.expert/explorer/testnet/tx/2a63d6a22886820534c47b27df457086745ce94dc884b639e596308dd278704c) |

## Project layout

```
contracts/escrow/        the Soroban contract (Rust) and its tests
app/                     the web app (Vite, React, TypeScript)
  src/lib/escrow.ts      contract client: typed reads, prepared writes
  src/lib/wallet.ts      Freighter connection and signing
  src/components/        order list, order detail, new-order form
scripts/demo.mjs         full lifecycle on testnet, prints every hash
scripts/deploy.mjs       build and deploy, writes deployments/testnet.json
deployments/             the deployed contract id and the last demo run
docs/screenshot.png      the app reading live testnet state
```

## Design notes and limits

- **The arbiter is trusted.** Disputes are all-or-nothing: the arbiter picks a side, there is no
  split. That is the right shape for a deposit of this size, but it is a real trust assumption.
- **Hashes prove the trail, not the photo.** The chain proves production evidence was not rewritten
  after the fact. It does not prove the photo shows this customer's desk. A future version would
  bind the photo to the order id and to a device signature.
- **No partial releases.** The deposit is one amount. Staged payments per production phase would be
  the natural next step.
- **Deadlines are ledger timestamps** in UTC seconds, not business days. A workshop and customer
  agree on an instant, not on a calendar.
- **Storage TTLs are extended on every touch** (120 days for orders, 30 for the instance), so an
  order stays readable for as long as it is in use.
- **Any Stellar asset works as the deposit token.** The demo uses native XLM; a stablecoin would
  behave the same way, which is what a real customer would want.

## License

MIT
