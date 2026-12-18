#![no_std]
//! Orbit Escrow - deposit escrow for made-to-order furniture.
//!
//! A workshop opens an order and names the deposit, the delivery deadline and an
//! arbiter. The customer pays the deposit into this contract. While the order is
//! in production the workshop posts stage proofs: the SHA-256 of a photo of that
//! production stage, chained to the previous stage so the trail cannot be
//! reordered or back-filled. When the customer confirms delivery the deposit is
//! released to the workshop. If the deadline passes with nothing delivered the
//! customer takes the deposit back. Either party can raise a dispute, which
//! freezes the money until the arbiter resolves it.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN, Env,
    Event as _, Vec,
};

// ---------------------------------------------------------------------------
// Storage lifetime
// ---------------------------------------------------------------------------

/// ~5 seconds per ledger on Stellar.
const DAY_IN_LEDGERS: u32 = 17_280;

const INSTANCE_TTL: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;

const ORDER_TTL: u32 = 120 * DAY_IN_LEDGERS;
const ORDER_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// Lifecycle of an order.
///
/// AwaitingDeposit -> Funded -> Released        (customer confirms delivery)
///                            -> Refunded        (deadline passes, customer claims)
///                            -> Disputed -> Released | Refunded (arbiter decides)
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    AwaitingDeposit,
    Funded,
    Disputed,
    Released,
    Refunded,
}

/// One production stage, proven by a photo hash chained to the previous stage.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StageProof {
    pub order_id: u64,
    pub index: u32,
    pub image_hash: BytesN<32>,
    /// `image_hash` of the previous stage, or 32 zero bytes for the first one.
    pub prev_hash: BytesN<32>,
    pub posted_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub workshop: Address,
    pub customer: Address,
    pub arbiter: Address,
    /// The asset the deposit is held in (any Stellar asset contract).
    pub token: Address,
    pub deposit: i128,
    /// Unix seconds. After this the customer can reclaim the deposit.
    pub delivery_deadline: u64,
    /// SHA-256 of the agreed specification / quotation document.
    pub spec_hash: BytesN<32>,
    pub status: Status,
    pub stage_count: u32,
    /// `image_hash` of the newest stage proof.
    pub last_stage_hash: BytesN<32>,
    /// SHA-256 of the written reason, set when a dispute is raised.
    pub dispute_hash: BytesN<32>,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    NextOrderId,
    Order(u64),
    Stage(u64, u32),
    CustomerOrders(Address),
    WorkshopOrders(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    OrderNotFound = 1,
    InvalidAmount = 2,
    InvalidDeadline = 3,
    InvalidParties = 4,
    WrongStatus = 5,
    DeadlinePassed = 6,
    DeadlineNotPassed = 7,
    NoStagesPosted = 8,
    NotAParty = 9,
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

#[contractevent]
pub struct OrderCreated {
    #[topic]
    pub order_id: u64,
    pub workshop: Address,
    pub customer: Address,
    pub deposit: i128,
    pub delivery_deadline: u64,
}

#[contractevent]
pub struct DepositFunded {
    #[topic]
    pub order_id: u64,
    pub customer: Address,
    pub amount: i128,
}

#[contractevent]
pub struct StagePosted {
    #[topic]
    pub order_id: u64,
    pub index: u32,
    pub image_hash: BytesN<32>,
    pub prev_hash: BytesN<32>,
}

#[contractevent]
pub struct DeliveryConfirmed {
    #[topic]
    pub order_id: u64,
    pub customer: Address,
}

#[contractevent]
pub struct FundsReleased {
    #[topic]
    pub order_id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct DisputeRaised {
    #[topic]
    pub order_id: u64,
    pub raised_by: Address,
    pub reason_hash: BytesN<32>,
}

#[contractevent]
pub struct DisputeResolved {
    #[topic]
    pub order_id: u64,
    pub released_to_workshop: bool,
    pub amount: i128,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct Escrow;

#[contractimpl]
impl Escrow {
    /// Open an order. Called by the workshop, which owns the commercial terms.
    #[allow(clippy::too_many_arguments)]
    pub fn create_order(
        env: Env,
        workshop: Address,
        customer: Address,
        arbiter: Address,
        token: Address,
        deposit: i128,
        delivery_deadline: u64,
        spec_hash: BytesN<32>,
    ) -> Result<u64, Error> {
        workshop.require_auth();

        if deposit <= 0 {
            return Err(Error::InvalidAmount);
        }
        if delivery_deadline <= env.ledger().timestamp() {
            return Err(Error::InvalidDeadline);
        }
        if workshop == customer {
            return Err(Error::InvalidParties);
        }

        let id = Self::next_order_id(&env);
        let order = Order {
            id,
            workshop: workshop.clone(),
            customer: customer.clone(),
            arbiter,
            token,
            deposit,
            delivery_deadline,
            spec_hash,
            status: Status::AwaitingDeposit,
            stage_count: 0,
            last_stage_hash: Self::zero_hash(&env),
            dispute_hash: Self::zero_hash(&env),
            created_at: env.ledger().timestamp(),
        };

        Self::save_order(&env, &order);

        let customer_key = DataKey::CustomerOrders(customer.clone());
        Self::push_id(&env, customer_key, id);
        let workshop_key = DataKey::WorkshopOrders(workshop.clone());
        Self::push_id(&env, workshop_key, id);

        OrderCreated {
            order_id: id,
            workshop,
            customer,
            deposit,
            delivery_deadline,
        }
        .publish(&env);

        Ok(id)
    }

    /// The customer pays the deposit into escrow.
    pub fn fund(env: Env, order_id: u64) -> Result<(), Error> {
        let mut order = Self::load_order(&env, order_id)?;

        if order.status != Status::AwaitingDeposit {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() >= order.delivery_deadline {
            return Err(Error::DeadlinePassed);
        }

        order.customer.require_auth();

        token::Client::new(&env, &order.token).transfer(
            &order.customer,
            &env.current_contract_address(),
            &order.deposit,
        );

        order.status = Status::Funded;
        Self::save_order(&env, &order);

        DepositFunded {
            order_id,
            customer: order.customer,
            amount: order.deposit,
        }
        .publish(&env);

        Ok(())
    }

    /// The workshop posts a production stage proof. Returns the stage index.
    ///
    /// Each proof is chained to the previous one, so the trail is append-only and
    /// its order cannot be rewritten without breaking the hashes.
    pub fn post_stage(
        env: Env,
        order_id: u64,
        image_hash: BytesN<32>,
    ) -> Result<u32, Error> {
        let mut order = Self::load_order(&env, order_id)?;

        // Proofs are accepted while the order is funded, and while a dispute is
        // open so the workshop can still add evidence to the record.
        if order.status != Status::Funded && order.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }

        order.workshop.require_auth();

        let index = order.stage_count;
        let prev_hash = order.last_stage_hash.clone();
        let proof = StageProof {
            order_id,
            index,
            image_hash: image_hash.clone(),
            prev_hash: prev_hash.clone(),
            posted_at: env.ledger().timestamp(),
        };

        let stage_key = DataKey::Stage(order_id, index);
        env.storage().persistent().set(&stage_key, &proof);
        env.storage()
            .persistent()
            .extend_ttl(&stage_key, ORDER_THRESHOLD, ORDER_TTL);

        order.stage_count = index + 1;
        order.last_stage_hash = image_hash.clone();
        Self::save_order(&env, &order);

        StagePosted {
            order_id,
            index,
            image_hash,
            prev_hash,
        }
        .publish(&env);

        Ok(index)
    }

    /// The customer confirms delivery. This releases the deposit to the workshop.
    pub fn confirm_delivery(env: Env, order_id: u64) -> Result<(), Error> {
        let mut order = Self::load_order(&env, order_id)?;

        if order.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        // A workshop that has shown no production evidence cannot take the money
        // on its own word.
        if order.stage_count == 0 {
            return Err(Error::NoStagesPosted);
        }

        order.customer.require_auth();

        order.status = Status::Released;
        Self::save_order(&env, &order);

        token::Client::new(&env, &order.token).transfer(
            &env.current_contract_address(),
            &order.workshop,
            &order.deposit,
        );

        DeliveryConfirmed {
            order_id,
            customer: order.customer,
        }
        .publish(&env);

        FundsReleased {
            order_id,
            to: order.workshop,
            amount: order.deposit,
        }
        .publish(&env);

        Ok(())
    }

    /// The deadline passed and nothing was delivered: the customer reclaims the
    /// deposit. Only possible while the order is funded, not while disputed.
    pub fn claim_refund(env: Env, order_id: u64) -> Result<(), Error> {
        let mut order = Self::load_order(&env, order_id)?;

        if order.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() <= order.delivery_deadline {
            return Err(Error::DeadlineNotPassed);
        }

        order.customer.require_auth();

        order.status = Status::Refunded;
        Self::save_order(&env, &order);

        token::Client::new(&env, &order.token).transfer(
            &env.current_contract_address(),
            &order.customer,
            &order.deposit,
        );

        FundsReleased {
            order_id,
            to: order.customer,
            amount: order.deposit,
        }
        .publish(&env);

        Ok(())
    }

    /// Either party freezes the money and hands the decision to the arbiter.
    pub fn raise_dispute(
        env: Env,
        order_id: u64,
        raised_by: Address,
        reason_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut order = Self::load_order(&env, order_id)?;

        if order.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if raised_by != order.customer && raised_by != order.workshop {
            return Err(Error::NotAParty);
        }

        raised_by.require_auth();

        order.status = Status::Disputed;
        order.dispute_hash = reason_hash.clone();
        Self::save_order(&env, &order);

        DisputeRaised {
            order_id,
            raised_by,
            reason_hash,
        }
        .publish(&env);

        Ok(())
    }

    /// The arbiter named at creation decides where the deposit goes.
    pub fn resolve_dispute(
        env: Env,
        order_id: u64,
        release_to_workshop: bool,
    ) -> Result<(), Error> {
        let mut order = Self::load_order(&env, order_id)?;

        if order.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }

        order.arbiter.require_auth();

        let recipient = if release_to_workshop {
            order.status = Status::Released;
            order.workshop.clone()
        } else {
            order.status = Status::Refunded;
            order.customer.clone()
        };
        Self::save_order(&env, &order);

        token::Client::new(&env, &order.token).transfer(
            &env.current_contract_address(),
            &recipient,
            &order.deposit,
        );

        DisputeResolved {
            order_id,
            released_to_workshop: release_to_workshop,
            amount: order.deposit,
        }
        .publish(&env);

        Ok(())
    }

    // -----------------------------------------------------------------------
    // Views
    // -----------------------------------------------------------------------

    pub fn get_order(env: Env, order_id: u64) -> Result<Order, Error> {
        Self::load_order(&env, order_id)
    }

    pub fn get_stage(env: Env, order_id: u64, index: u32) -> Result<StageProof, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Stage(order_id, index))
            .ok_or(Error::OrderNotFound)
    }

    pub fn stage_count(env: Env, order_id: u64) -> Result<u32, Error> {
        Ok(Self::load_order(&env, order_id)?.stage_count)
    }

    pub fn order_count(env: Env) -> u64 {
        Self::next_order_id(&env) - 1
    }

    pub fn orders_by_customer(env: Env, customer: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::CustomerOrders(customer))
            .unwrap_or(Vec::new(&env))
    }

    pub fn orders_by_workshop(env: Env, workshop: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::WorkshopOrders(workshop))
            .unwrap_or(Vec::new(&env))
    }

    /// Escrowed balance for an order: the deposit while it is still held.
    pub fn escrowed(env: Env, order_id: u64) -> Result<i128, Error> {
        let order = Self::load_order(&env, order_id)?;
        Ok(match order.status {
            Status::Funded | Status::Disputed => order.deposit,
            _ => 0,
        })
    }

    pub fn version() -> u32 {
        1
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    fn zero_hash(env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &[0u8; 32])
    }

    fn next_order_id(env: &Env) -> u64 {
        let key = DataKey::NextOrderId;
        let id: u64 = env.storage().instance().get(&key).unwrap_or(1);
        env.storage().instance().set(&key, &(id + 1));
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_TTL);
        id
    }

    fn load_order(env: &Env, order_id: u64) -> Result<Order, Error> {
        let key = DataKey::Order(order_id);
        let order: Order = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::OrderNotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, ORDER_THRESHOLD, ORDER_TTL);
        Ok(order)
    }

    fn save_order(env: &Env, order: &Order) {
        let key = DataKey::Order(order.id);
        env.storage().persistent().set(&key, order);
        env.storage()
            .persistent()
            .extend_ttl(&key, ORDER_THRESHOLD, ORDER_TTL);
    }

    fn push_id(env: &Env, key: DataKey, id: u64) {
        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or(Vec::new(env));
        ids.push_back(id);
        env.storage().persistent().set(&key, &ids);
        env.storage()
            .persistent()
            .extend_ttl(&key, ORDER_THRESHOLD, ORDER_TTL);
    }
}

mod test;
