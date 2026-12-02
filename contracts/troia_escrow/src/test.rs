use super::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use troy_pool::{TroyPool, TroyPoolClient};

fn setup() -> (Env, Address, Address, Address, Address, BytesN<32>) {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().with_mut(|l| l.timestamp = 100);
    let admin = Address::generate(&e);
    let merchant = Address::generate(&e);
    let token = e
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let pool = e.register(TroyPool, (admin.clone(), admin.clone(), token.clone()));
    token::StellarAssetClient::new(&e, &token).mint(&pool, &1000);
    let escrow = e.register(TroiaEscrow, (pool.clone(), token.clone(), admin));
    let id = BytesN::from_array(&e, &[1; 32]);
    TroyPoolClient::new(&e, &pool).pay(&id, &100, &1, &escrow, &id);
    (e, pool, escrow, token, merchant, id)
}
#[test]
fn release_requires_merchant_and_pays_once() {
    let (e, pool, escrow, asset, merchant, id) = setup();
    let c = TroiaEscrowClient::new(&e, &escrow);
    c.lock(&id, &merchant, &100, &200);
    assert_eq!(c.locked(), 100);
    assert_eq!(c.order(&id).unwrap().funding_account, pool);
    e.set_auths(&[]);
    assert!(c.try_accept(&id).is_err());
    e.mock_all_auths();
    c.accept(&id);
    assert_eq!(token::TokenClient::new(&e, &asset).balance(&merchant), 100);
    assert_eq!(c.locked(), 0);
    assert_eq!(c.try_accept(&id), Err(Ok(Error::NotHeld)));
    assert_eq!(c.try_expire(&id), Err(Ok(Error::NotHeld)));
}
#[test]
fn exact_deadline_blocks_accept_and_returns_only_to_pool() {
    let (e, pool, escrow, asset, merchant, id) = setup();
    let c = TroiaEscrowClient::new(&e, &escrow);
    c.lock(&id, &merchant, &100, &200);
    assert_eq!(c.try_expire(&id), Err(Ok(Error::NotExpired)));
    e.ledger().with_mut(|l| l.timestamp = 200);
    assert_eq!(c.try_accept(&id), Err(Ok(Error::Expired)));
    e.set_auths(&[]);
    c.expire(&id);
    assert_eq!(token::TokenClient::new(&e, &asset).balance(&pool), 1000);
    assert_eq!(token::TokenClient::new(&e, &asset).balance(&merchant), 0);
    assert_eq!(c.order(&id).unwrap().status, Status::Returned);
    assert_eq!(c.try_expire(&id), Err(Ok(Error::NotHeld)));
}
#[test]
fn invalid_funding_duplicate_and_unauthorized_lock_fail_closed() {
    let (e, _, escrow, _, merchant, id) = setup();
    let c = TroiaEscrowClient::new(&e, &escrow);
    assert_eq!(
        c.try_lock(&id, &merchant, &101, &200),
        Err(Ok(Error::BadFunding))
    );
    assert_eq!(
        c.try_lock(&BytesN::from_array(&e, &[9; 32]), &merchant, &100, &200),
        Err(Ok(Error::BadFunding))
    );
    e.set_auths(&[]);
    assert!(c.try_lock(&id, &merchant, &100, &200).is_err());
    e.mock_all_auths();
    c.lock(&id, &merchant, &100, &200);
    assert_eq!(
        c.try_lock(&id, &merchant, &100, &200),
        Err(Ok(Error::Duplicate))
    );
}
#[test]
fn late_recovery_can_only_return_and_preserves_multiple_order_balances() {
    let (e, pool, escrow, asset, merchant, id) = setup();
    let c = TroiaEscrowClient::new(&e, &escrow);
    e.ledger().with_mut(|l| l.timestamp = 300);
    c.lock(&id, &merchant, &100, &200);
    assert_eq!(c.try_accept(&id), Err(Ok(Error::Expired)));
    let id2 = BytesN::from_array(&e, &[2; 32]);
    TroyPoolClient::new(&e, &pool).pay(&id2, &200, &1, &escrow, &id2);
    c.lock(&id2, &merchant, &200, &500);
    c.expire(&id);
    assert_eq!(c.locked(), 200);
    assert_eq!(token::TokenClient::new(&e, &asset).balance(&escrow), 200);
    c.accept(&id2);
    assert_eq!(c.locked(), 0);
}
