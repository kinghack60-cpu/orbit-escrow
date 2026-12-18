# Orbit Escrow

![CI](https://github.com/kinghack60-cpu/orbit-escrow/actions/workflows/ci.yml/badge.svg)

Deposit escrow for made-to-order furniture. The deposit sits in a Soroban contract on Stellar. The
workshop proves each production stage with a photo hash chained to the one before it. The customer
releases the money when the piece arrives, and takes it back if the delivery date passes with
nothing delivered.

![the app reading the contract on testnet](docs/demo.gif)

## Why I built it

I build the systems for an office-furniture factory in Egypt. A customer orders a set of
workstations, pays a deposit so the factory can buy the wood, then waits eight weeks and hopes.

That deposit is the whole problem in one payment. The customer has no proof of anything until the
truck arrives. The factory has no proof the customer will still take delivery once the veneer is
cut. Today it runs on a receipt, a WhatsApp thread and good faith.

The complaints are not a secret. Egypt's consumer agency counted 5,200 furniture complaints in 2022,
6,150 in 2023, 6,000 in 2024, and about 5,000 in the first half of 2025 alone; the two things people
complain about most are late delivery and goods that do not match what was agreed
([Ahram](https://gate.ahram.org.eg/Massai/News/5297592.aspx),
[Veto](https://www.vetogate.com/5502598)). The agency is drafting a standard contract for the
furniture market for exactly this reason.

The law is on the customer's side, eventually. In October 2026 a Cairo court ordered a furniture
company to refund the EGP 367,370 it had taken from a customer and pay EGP 50,000 in compensation,
after the company missed the agreed delivery dates and then tried to keep 20% as a cancellation
penalty. She got her money back. It took a lawsuit
([Youm7](https://www.youm7.com/story/2026/10/20/%D8%A7%D8%B4%D8%AA%D8%B1%D9%8A%D8%AA-%D8%A3%D8%AB%D8%A7%D8%AB-%D9%88%D8%A7%D9%84%D8%B4%D8%B1%D9%83%D8%A9-%D8%A7%D8%AA%D8%A3%D8%AE%D8%B1%D8%AA-%D9%81%D9%89-%D8%A7%D9%84%D8%AA%D8%B3%D9%84%D9%8A%D9%85-%D9%87%D9%84-%D9%85%D9%86-%D8%AD%D9%82%D9%83-%D8%AA%D8%B3%D8%AA%D8%B1%D8%AF/7586844)).

The market is not small: about $4bn a year in furniture, and the wood and furniture sector employs
roughly 69,000 people across 15,800 workshops
([Al-Masry Al-Youm](https://www.almasryalyoum.com/news/details/4200648),
[Ahram](https://gate.ahram.org.eg/Massai/News/5297592.aspx)). Those workshops are not going to adopt
an escrow protocol because a hackathon asked them to. They will use it when a customer asks for it,
or when a tender demands it.

So the bet is narrow on purpose: the deposit already exists, both sides already argue about it, and
nobody in this market is going to change how furniture is bought. The deposit just needs to do its
job.

## What happens to the deposit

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

The contract holds no keys and decides nothing by itself. It enforces order: no release without a
stage proof, no refund before the deadline, no release while a dispute is open, no dispute from
someone who is not a party to the order.

## The part that is actually new

Normal escrow gives you a binary promise: delivered or not, money moves or it does not. A furniture
order is not binary. It has stages, frame then veneer then upholstery then finishing, and the
arguments happen at stage level: the wrong veneer, the wrong colour, a table 5cm short of the
drawing.

So every `post_stage` call stores `sha256(photo)` together with the hash of the stage before it, and
the contract keeps the newest hash on the order. Stage n can only be appended to stage n-1. Evidence
cannot be inserted later, reordered or back-filled: change one photo and every hash after it stops
matching. The app recomputes the chain from chain state and says either "hash chain verified" or
"chain broken".

The customer ends up holding a production trail they can check themselves, in order, instead of a
promise that something was shipped. That is the difference between "trust me, it is coming" and
"here is the record". Photos never leave the two parties; 32 bytes per stage go on chain.

## Live on testnet

| | |
|---|---|
| Contract | [`CDQ7KKYWT3FF7QSQWYKAAXWYY42G77MX7CWSYO663KNU5GZ7THUXJ5UO`](https://stellar.expert/explorer/testnet/contract/CDQ7KKYWT3FF7QSQWYKAAXWYY42G77MX7CWSYO663KNU5GZ7THUXJ5UO) |
| Wasm hash | `782ff981a8026b393827402bd0dd56e05f3871a89780619a92a59217cbb8339f` (14,084 bytes) |
| Deploy tx | [`26a7558d…c40c5`](https://stellar.expert/explorer/testnet/tx/26a7558d94fcc282243a581797b2b687836279ea0934da803af66ad96f2c40c5) |
| Deposit asset | native XLM asset contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Network | testnet (`Test SDF Network ; September 2015`) |

Rebuilding the contract with `stellar contract build` on stellar-cli 30.1.0 gives back the same wasm hash and the same 14,084 bytes, so what is deployed is what is in `contracts/escrow`.

Every order these scripts and tests have ever created is still on the contract, fourteen of them at
the time of writing. Order #4 is left open with 25 XLM in escrow on purpose, so the app always has
something to act on.

## Look at it without installing anything

`docs/demo/` is a prebuilt copy of the app, and jsDelivr serves it straight out of this repo:

https://cdn.jsdelivr.net/gh/kinghack60-cpu/orbit-escrow@main/docs/demo/index.html

It reads the contract on testnet, so it needs a network connection and nothing else. If that link is
stale after a push, jsDelivr is caching; the copy under `docs/demo/` is rebuilt with
`npm run build:demo`.

The recording at the top is the app on testnet, re-reading the contract after each step. The steps
themselves were signed by `scripts/record-demo.mjs` with throwaway keypairs, not by clicking buttons
in the UI, because the UI needs a wallet extension and the machine that recorded it had none. Every
frame is real chain state; the buttons are the part the GIF does not show.

## Running it

Prerequisites: Rust with `wasm32v1-none`, Stellar CLI 30.x to build or deploy the contract, Node 20
or newer.

```bash
npm install
npm run dev          # http://localhost:5173
```

The app reads every order straight from testnet, so it shows live data with no wallet connected. To
act on an order, install [Freighter](https://freighter.app), switch it to testnet and press Connect.
Buttons appear only for the role your address holds on the selected order.

```bash
npm run demo         # four scenarios end to end on testnet, prints every hash
npm test             # app unit tests
npm run test:contract
npm run build:contract
npm run deploy -- --source mykey
```

`npm run demo` creates three funded testnet accounts and runs four scenarios: happy path, refund
after the deadline, dispute resolved by the arbiter, and one order left open. It takes about two
minutes because the refund scenario waits out a real 30 second deadline. `--scenario=happy` runs one,
`--fast` skips the wait.

## Tests

21 tests run against the real Soroban host (`npm run test:contract`): the happy path, the refund
window, dispute freeze, arbiter resolution both ways, double funding, funding after the deadline,
creation validation, the hash chain, a missing stage proof, a missing signature, non-party disputes,
closed orders, order indexes, unknown ids, the escrowed balance through the lifecycle, the exact
token movements on funding and release, stage proofs refused before payment, evidence allowed during
a dispute, the deadline boundary, and a resolved dispute closing every other path.

17 unit tests on the app side cover the decoders, the argument types and the formatting the UI leans
on. There is one more test that is opt-in, because it needs the network and two funded accounts:

```bash
ORBIT_LIVE=1 npm test --workspace app
```

It opens an order, funds it, posts two stage proofs and releases the deposit using the app's own
client code, with only the Freighter call stubbed out. It last ran on 18 December 2026 and produced
order #5:

| Step | Transaction |
|---|---|
| create_order | [`b703c1e3…32afa8`](https://stellar.expert/explorer/testnet/tx/b703c1e31484e297791b7de5dd82da611892b381cc2a28e16b7894693732afa8) |
| fund 25 XLM | [`01a3ff93…cc8c27`](https://stellar.expert/explorer/testnet/tx/01a3ff9385a51bdf9977c11c2940e59799dabe11dfeaa8e0af05d74d5ecc8c27) |
| post_stage 0 | [`0c679be0…486b65`](https://stellar.expert/explorer/testnet/tx/0c679be066fb7a9cb438b945b93405a2a699a8ca8f88902c8d2828e421486b65) |
| post_stage 1 | [`5b28342e…8f9879`](https://stellar.expert/explorer/testnet/tx/5b28342e5c14a8106426f911a8d41a8dfe36d4a8b760f12daf8b8eb40c8f9879) |
| confirm_delivery | [`99d6eb63…a94d2f`](https://stellar.expert/explorer/testnet/tx/99d6eb63683e7c9a136287e4fe03e67bc827fa591274a4627efe0dcea0a94d2f) |

CI runs the contract tests, builds the wasm with stellar-cli 30.1.0, lints the app, runs the unit
tests and builds it, on every push.

## Contract interface

| Function | Who calls it | What it does |
|---|---|---|
| `create_order(workshop, customer, arbiter, token, deposit, deadline, spec_hash)` | workshop | Opens an order, returns the id |
| `fund(order_id)` | customer | Moves the deposit from the customer into the contract |
| `post_stage(order_id, image_hash)` | workshop | Appends a chained stage proof, returns its index |
| `confirm_delivery(order_id)` | customer | Releases the deposit to the workshop (needs one stage proof) |
| `claim_refund(order_id)` | customer | Returns the deposit after the deadline |
| `raise_dispute(order_id, raised_by, reason_hash)` | customer or workshop | Freezes the money |
| `resolve_dispute(order_id, release_to_workshop)` | arbiter | Sends the deposit to the chosen side |
| `get_order`, `get_stage`, `stage_count`, `order_count`, `orders_by_customer`, `orders_by_workshop`, `escrowed`, `version` | anyone | Read-only views |

Errors are typed (`OrderNotFound`, `WrongStatus`, `DeadlinePassed`, `DeadlineNotPassed`,
`NoStagesPosted`, `NotAParty`, `InvalidAmount`, `InvalidDeadline`, `InvalidParties`), and every state
change emits an event.

## Transactions from the first demo run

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

## What is not done, and what I do not know

**The Freighter popup was never tested in a browser.** The app's write path, everything from
building the transaction to polling for the result, is covered by the live test above with a real
signature. What is not covered is the handoff to the extension itself: the Connect button and the
approval window. I did not have a browser with Freighter on the machine that built this. If Connect
does nothing, that is where to look first.

**The arbiter is one address.** Not a panel, not a multisig, no appeal. It is all-or-nothing: the
arbiter picks a side, there is no split. For a deposit this size I think that is the right shape, but
it is a trust assumption and it is the first thing a serious deployment would change.

**A hash proves the trail, not the photo.** The chain proves the evidence was not rewritten after the
fact. It does not prove the photo shows this customer's desk. Binding the photo to the order id and
to a device signature is the fix, and it is not in this version.

**No partial releases.** One deposit, released once. Paying per production stage is the obvious next
step and it needs a decision about who absorbs a failed stage.

**It is testnet money.** XLM, not Egyptian pounds. Any Stellar asset works as the deposit token and a
stablecoin would behave the same way, but the customer still has to get XLM from somewhere, and that
on-ramp is the real adoption problem, not the contract.

**Deadlines are ledger timestamps** in UTC seconds. Two parties agree on an instant, not on a
calendar of business days.

**The contract never deletes anything.** Every order the scripts and tests have created is still
there, which is why the list in the app scrolls. Storage lifetime is extended on every touch (120
days for orders, 30 for the instance).

## Layout

```
contracts/escrow/        the Soroban contract (Rust) and its 21 tests
app/                     the web app (Vite, React, TypeScript)
  src/lib/escrow.ts      contract client: typed reads, prepared writes
  src/lib/wallet.ts      Freighter connection and signing
  src/components/        order list, order detail, new-order form
scripts/demo.mjs         full lifecycle on testnet, prints every hash
scripts/deploy.mjs       build and deploy, writes deployments/testnet.json
scripts/record-demo.mjs  records docs/demo.gif from the running app
deployments/             the deployed contract id and the last demo run
docs/demo/               prebuilt copy of the app, no install needed
docs/demo.gif            the recording at the top of this file
```

Built for Stellar Hacks: Full Orbit, December 2026.

MIT.
