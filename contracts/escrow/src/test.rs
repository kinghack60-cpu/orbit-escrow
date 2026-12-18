#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, Address, BytesN, Env,
};

const NOW: u64 = 1_700_000_000;
const DAY: u64 = 86_400;
const DEPOSIT: i128 = 5_000;

struct Ctx {
    env: Env,
    contract: Address,
    token: Address,
}

fn setup() -> Ctx {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);

    let contract = env.register(Escrow, ());
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);

    Ctx {
        env,
        contract,
        token: sac.address(),
    }
}

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

/// Create an order and fund it. Returns (order_id, workshop, customer, arbiter).
fn funded_order(ctx: &Ctx) -> (u64, Address, Address, Address) {
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);

    token::StellarAssetClient::new(&ctx.env, &ctx.token).mint(&customer, &20_000);

    let id = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &DEPOSIT,
        &(NOW + 30 * DAY),
        &hash(&ctx.env, 7),
    );
    client.fund(&id);

    (id, workshop, customer, arbiter)
}

#[test]
fn happy_path_releases_the_deposit_to_the_workshop() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let tokens = token::Client::new(&ctx.env, &ctx.token);
    let (id, workshop, customer, _) = funded_order(&ctx);

    assert_eq!(tokens.balance(&customer), 20_000 - DEPOSIT);
    assert_eq!(tokens.balance(&ctx.contract), DEPOSIT);

    client.post_stage(&id, &hash(&ctx.env, 1));
    client.post_stage(&id, &hash(&ctx.env, 2));
    client.confirm_delivery(&id);

    let order = client.get_order(&id);
    assert_eq!(order.status, Status::Released);
    assert_eq!(order.stage_count, 2);
    assert_eq!(tokens.balance(&workshop), DEPOSIT);
    assert_eq!(tokens.balance(&ctx.contract), 0);
    assert_eq!(client.escrowed(&id), 0);
}

#[test]
fn customer_reclaims_the_deposit_after_the_deadline() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let tokens = token::Client::new(&ctx.env, &ctx.token);
    let (id, workshop, customer, _) = funded_order(&ctx);

    ctx.env.ledger().set_timestamp(NOW + 30 * DAY + 1);
    client.claim_refund(&id);

    assert_eq!(client.get_order(&id).status, Status::Refunded);
    assert_eq!(tokens.balance(&customer), 20_000);
    assert_eq!(tokens.balance(&workshop), 0);
    assert_eq!(tokens.balance(&ctx.contract), 0);
}

#[test]
fn refund_is_rejected_before_the_deadline() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, _, _) = funded_order(&ctx);

    ctx.env.ledger().set_timestamp(NOW + 10 * DAY);
    assert_eq!(client.try_claim_refund(&id), Err(Ok(Error::DeadlineNotPassed)));
}

#[test]
fn delivery_cannot_be_confirmed_without_a_stage_proof() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, _, _) = funded_order(&ctx);

    assert_eq!(
        client.try_confirm_delivery(&id),
        Err(Ok(Error::NoStagesPosted))
    );
}

#[test]
fn a_dispute_freezes_release_until_the_arbiter_decides() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let tokens = token::Client::new(&ctx.env, &ctx.token);
    let (id, workshop, customer, _) = funded_order(&ctx);

    client.post_stage(&id, &hash(&ctx.env, 1));
    client.raise_dispute(&id, &customer, &hash(&ctx.env, 99));

    // Frozen: neither side can move the money on its own.
    assert_eq!(
        client.try_confirm_delivery(&id),
        Err(Ok(Error::WrongStatus))
    );
    ctx.env.ledger().set_timestamp(NOW + 40 * DAY);
    assert_eq!(client.try_claim_refund(&id), Err(Ok(Error::WrongStatus)));
    assert_eq!(client.escrowed(&id), DEPOSIT);

    client.resolve_dispute(&id, &false);

    assert_eq!(client.get_order(&id).status, Status::Refunded);
    assert_eq!(tokens.balance(&customer), 20_000);
    assert_eq!(tokens.balance(&workshop), 0);
}

#[test]
fn the_arbiter_can_release_a_disputed_deposit_to_the_workshop() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let tokens = token::Client::new(&ctx.env, &ctx.token);
    let (id, workshop, _, _) = funded_order(&ctx);

    client.raise_dispute(&id, &workshop, &hash(&ctx.env, 42));
    client.resolve_dispute(&id, &true);

    assert_eq!(client.get_order(&id).status, Status::Released);
    assert_eq!(tokens.balance(&workshop), DEPOSIT);
}

#[test]
fn an_order_can_only_be_funded_once() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, _, _) = funded_order(&ctx);

    assert_eq!(client.try_fund(&id), Err(Ok(Error::WrongStatus)));
}

#[test]
fn funding_is_rejected_after_the_deadline() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);
    token::StellarAssetClient::new(&ctx.env, &ctx.token).mint(&customer, &20_000);

    let id = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &DEPOSIT,
        &(NOW + DAY),
        &hash(&ctx.env, 7),
    );

    ctx.env.ledger().set_timestamp(NOW + DAY);
    assert_eq!(client.try_fund(&id), Err(Ok(Error::DeadlinePassed)));
}

#[test]
fn order_terms_are_validated_at_creation() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);

    assert_eq!(
        client.try_create_order(
            &workshop,
            &customer,
            &arbiter,
            &ctx.token,
            &0,
            &(NOW + DAY),
            &hash(&ctx.env, 1),
        ),
        Err(Ok(Error::InvalidAmount))
    );

    assert_eq!(
        client.try_create_order(
            &workshop,
            &customer,
            &arbiter,
            &ctx.token,
            &DEPOSIT,
            &NOW,
            &hash(&ctx.env, 1),
        ),
        Err(Ok(Error::InvalidDeadline))
    );

    assert_eq!(
        client.try_create_order(
            &workshop,
            &workshop,
            &arbiter,
            &ctx.token,
            &DEPOSIT,
            &(NOW + DAY),
            &hash(&ctx.env, 1),
        ),
        Err(Ok(Error::InvalidParties))
    );
}

#[test]
fn stage_proofs_form_a_hash_chain() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, _, _) = funded_order(&ctx);

    client.post_stage(&id, &hash(&ctx.env, 11));
    client.post_stage(&id, &hash(&ctx.env, 22));
    client.post_stage(&id, &hash(&ctx.env, 33));

    let first = client.get_stage(&id, &0);
    assert_eq!(first.prev_hash, BytesN::from_array(&ctx.env, &[0u8; 32]));
    assert_eq!(first.image_hash, hash(&ctx.env, 11));

    for i in 1..3u32 {
        let prev = client.get_stage(&id, &(i - 1));
        let stage = client.get_stage(&id, &i);
        assert_eq!(stage.prev_hash, prev.image_hash);
        assert_eq!(stage.index, i);
    }

    let order = client.get_order(&id);
    assert_eq!(order.stage_count, 3);
    assert_eq!(order.last_stage_hash, hash(&ctx.env, 33));
}

#[test]
fn confirming_without_the_customers_signature_fails() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, _, _) = funded_order(&ctx);

    client.post_stage(&id, &hash(&ctx.env, 1));

    // Turn off auth mocking: the customer never signed anything.
    ctx.env.mock_auths(&[]);
    assert!(client.try_confirm_delivery(&id).is_err());
}

#[test]
fn only_a_party_to_the_order_can_raise_a_dispute() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, _, _) = funded_order(&ctx);
    let outsider = Address::generate(&ctx.env);

    assert_eq!(
        client.try_raise_dispute(&id, &outsider, &hash(&ctx.env, 5)),
        Err(Ok(Error::NotAParty))
    );
}

#[test]
fn a_finished_order_cannot_be_disputed_or_refunded_again() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, workshop, _, _) = funded_order(&ctx);

    client.post_stage(&id, &hash(&ctx.env, 1));
    client.confirm_delivery(&id);

    assert_eq!(
        client.try_raise_dispute(&id, &workshop, &hash(&ctx.env, 2)),
        Err(Ok(Error::WrongStatus))
    );
    ctx.env.ledger().set_timestamp(NOW + 60 * DAY);
    assert_eq!(client.try_claim_refund(&id), Err(Ok(Error::WrongStatus)));
}

#[test]
fn orders_are_indexed_for_both_parties() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);

    let a = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &DEPOSIT,
        &(NOW + 10 * DAY),
        &hash(&ctx.env, 1),
    );
    let b = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &1_000,
        &(NOW + 20 * DAY),
        &hash(&ctx.env, 2),
    );

    assert_eq!(client.order_count(), 2);
    assert_eq!(
        client.orders_by_customer(&customer),
        soroban_sdk::vec![&ctx.env, a, b]
    );
    assert_eq!(
        client.orders_by_workshop(&workshop),
        soroban_sdk::vec![&ctx.env, a, b]
    );
}

#[test]
fn unknown_orders_are_reported_not_panicked() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);

    assert_eq!(client.try_get_order(&99), Err(Ok(Error::OrderNotFound)));
    assert_eq!(client.try_stage_count(&99), Err(Ok(Error::OrderNotFound)));
    assert_eq!(client.version(), 1);
}

#[test]
fn the_escrowed_view_follows_the_deposit_through_the_lifecycle() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);

    let id = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &DEPOSIT,
        &(NOW + 30 * DAY),
        &hash(&ctx.env, 1),
    );

    // Nothing is held until the customer actually pays.
    assert_eq!(client.escrowed(&id), 0);

    token::StellarAssetClient::new(&ctx.env, &ctx.token).mint(&customer, &20_000);
    client.fund(&id);
    assert_eq!(client.escrowed(&id), DEPOSIT);

    client.post_stage(&id, &hash(&ctx.env, 2));
    client.confirm_delivery(&id);
    assert_eq!(client.escrowed(&id), 0);
}

#[test]
fn funding_moves_the_deposit_and_release_pays_the_workshop() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let token_client = token::Client::new(&ctx.env, &ctx.token);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);
    token::StellarAssetClient::new(&ctx.env, &ctx.token).mint(&customer, &20_000);

    let id = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &DEPOSIT,
        &(NOW + 30 * DAY),
        &hash(&ctx.env, 1),
    );

    client.fund(&id);
    assert_eq!(token_client.balance(&customer), 20_000 - DEPOSIT);
    assert_eq!(token_client.balance(&ctx.contract), DEPOSIT);
    assert_eq!(token_client.balance(&workshop), 0);

    client.post_stage(&id, &hash(&ctx.env, 2));
    client.confirm_delivery(&id);
    assert_eq!(token_client.balance(&workshop), DEPOSIT);
    assert_eq!(token_client.balance(&ctx.contract), 0);
}

#[test]
fn stage_proofs_are_rejected_before_the_deposit_is_paid() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let workshop = Address::generate(&ctx.env);
    let customer = Address::generate(&ctx.env);
    let arbiter = Address::generate(&ctx.env);

    let id = client.create_order(
        &workshop,
        &customer,
        &arbiter,
        &ctx.token,
        &DEPOSIT,
        &(NOW + 30 * DAY),
        &hash(&ctx.env, 1),
    );

    assert_eq!(
        client.try_post_stage(&id, &hash(&ctx.env, 2)),
        Err(Ok(Error::WrongStatus))
    );
}

#[test]
fn the_workshop_can_keep_posting_evidence_during_a_dispute() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, workshop, _, _) = funded_order(&ctx);

    client.post_stage(&id, &hash(&ctx.env, 1));
    client.raise_dispute(&id, &workshop, &hash(&ctx.env, 9));

    // A dispute freezes the money, not the record: the workshop can still add
    // evidence while the arbiter is deciding.
    let index = client.post_stage(&id, &hash(&ctx.env, 2));
    assert_eq!(index, 1);
    assert_eq!(client.get_stage(&id, &1).prev_hash, hash(&ctx.env, 1));
    assert_eq!(client.get_order(&id).status, Status::Disputed);
}

#[test]
fn the_refund_window_opens_after_the_deadline_not_at_it() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, _, customer, _) = funded_order(&ctx);
    let deadline = client.get_order(&id).delivery_deadline;

    ctx.env.ledger().set_timestamp(deadline);
    assert_eq!(client.try_claim_refund(&id), Err(Ok(Error::DeadlineNotPassed)));

    ctx.env.ledger().set_timestamp(deadline + 1);
    client.claim_refund(&id);
    assert_eq!(client.get_order(&id).status, Status::Refunded);
    assert_eq!(
        token::Client::new(&ctx.env, &ctx.token).balance(&customer),
        20_000
    );
}

#[test]
fn a_resolved_dispute_closes_the_order() {
    let ctx = setup();
    let client = EscrowClient::new(&ctx.env, &ctx.contract);
    let (id, workshop, customer, _) = funded_order(&ctx);

    client.post_stage(&id, &hash(&ctx.env, 1));
    client.raise_dispute(&id, &customer, &hash(&ctx.env, 9));
    client.resolve_dispute(&id, &true);

    assert_eq!(client.get_order(&id).status, Status::Released);
    assert_eq!(
        token::Client::new(&ctx.env, &ctx.token).balance(&workshop),
        DEPOSIT
    );
    assert_eq!(client.try_resolve_dispute(&id, &false), Err(Ok(Error::WrongStatus)));
    assert_eq!(client.try_claim_refund(&id), Err(Ok(Error::WrongStatus)));
    assert_eq!(client.try_confirm_delivery(&id), Err(Ok(Error::WrongStatus)));
}
