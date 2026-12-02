#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, BytesN, Env,
};

const DAY: u32 = 17_280;
const TTL: u32 = 120 * DAY;

#[contracttype]
#[derive(Clone)]
pub struct Payment {
    pub destination: Address,
    pub amount: i128,
    pub token: Address,
}

#[contractclient(name = "PoolClient")]
pub trait Pool {
    fn payment(env: Env, tx_id: BytesN<32>) -> Option<Payment>;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Held,
    Released,
    Returned,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub merchant: Address,
    pub funding_account: Address,
    pub token: Address,
    pub amount: i128,
    pub deadline: u64,
    pub status: Status,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Pool,
    Token,
    Locker,
    Locked,
    Order(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Duplicate = 1,
    BadFunding = 2,
    Invalid = 3,
    NotHeld = 4,
    Expired = 5,
    NotExpired = 6,
    Missing = 7,
}

#[contractevent]
pub struct EscrowChanged {
    #[topic]
    pub order_id: BytesN<32>,
    pub order: Order,
}

#[contract]
pub struct TroiaEscrow;

fn bump(e: &Env) {
    e.storage().instance().extend_ttl(29 * DAY, 30 * DAY);
}
fn save(e: &Env, id: &BytesN<32>, order: &Order) {
    let k = Key::Order(id.clone());
    e.storage().persistent().set(&k, order);
    e.storage().persistent().extend_ttl(&k, TTL - DAY, TTL);
    bump(e);
    EscrowChanged {
        order_id: id.clone(),
        order: order.clone(),
    }
    .publish(e);
}
fn read(e: &Env, id: &BytesN<32>) -> Result<Order, Error> {
    let k = Key::Order(id.clone());
    let o = e.storage().persistent().get(&k).ok_or(Error::Missing)?;
    e.storage().persistent().extend_ttl(&k, TTL - DAY, TTL);
    bump(e);
    Ok(o)
}

#[contractimpl]
impl TroiaEscrow {
    pub fn __constructor(e: Env, pool: Address, token: Address, locker: Address) {
        e.storage().instance().set(&Key::Pool, &pool);
        e.storage().instance().set(&Key::Token, &token);
        e.storage().instance().set(&Key::Locker, &locker);
        e.storage().instance().set(&Key::Locked, &0i128);
        bump(&e);
    }

    /// Attribute an already-confirmed pool payment, once. The pool's immutable payment proof binds
    /// the asset, amount and destination; the authorized locker binds the merchant and deadline.
    /// Late attribution is allowed for crash recovery, but a late order can only be returned.
    pub fn lock(
        e: Env,
        id: BytesN<32>,
        merchant: Address,
        amount: i128,
        deadline: u64,
    ) -> Result<(), Error> {
        let locker: Address = e.storage().instance().get(&Key::Locker).unwrap();
        locker.require_auth();
        let pool: Address = e.storage().instance().get(&Key::Pool).unwrap();
        let asset: Address = e.storage().instance().get(&Key::Token).unwrap();
        if amount <= 0
            || deadline == 0
            || merchant == e.current_contract_address()
            || merchant == pool
        {
            return Err(Error::Invalid);
        }
        if e.storage().persistent().has(&Key::Order(id.clone())) {
            return Err(Error::Duplicate);
        }
        let p = PoolClient::new(&e, &pool)
            .payment(&id)
            .ok_or(Error::BadFunding)?;
        if p.destination != e.current_contract_address() || p.amount != amount || p.token != asset {
            return Err(Error::BadFunding);
        }
        let locked: i128 = e.storage().instance().get(&Key::Locked).unwrap();
        let next = locked.checked_add(amount).ok_or(Error::Invalid)?;
        if token::TokenClient::new(&e, &asset).balance(&e.current_contract_address()) < next {
            return Err(Error::BadFunding);
        }
        e.storage().instance().set(&Key::Locked, &next);
        save(
            &e,
            &id,
            &Order {
                merchant,
                funding_account: pool,
                token: asset,
                amount,
                deadline,
                status: Status::Held,
            },
        );
        Ok(())
    }

    pub fn accept(e: Env, id: BytesN<32>) -> Result<(), Error> {
        let mut o = read(&e, &id)?;
        o.merchant.require_auth();
        if o.status != Status::Held {
            return Err(Error::NotHeld);
        }
        if e.ledger().timestamp() >= o.deadline {
            return Err(Error::Expired);
        }
        o.status = Status::Released;
        let locked: i128 = e.storage().instance().get(&Key::Locked).unwrap();
        e.storage()
            .instance()
            .set(&Key::Locked, &(locked - o.amount));
        save(&e, &id, &o);
        token::TokenClient::new(&e, &o.token).transfer(
            &e.current_contract_address(),
            &o.merchant,
            &o.amount,
        );
        Ok(())
    }

    /// Permissionless trigger, fixed destination. No caller can redirect an expired order.
    pub fn expire(e: Env, id: BytesN<32>) -> Result<(), Error> {
        let mut o = read(&e, &id)?;
        if o.status != Status::Held {
            return Err(Error::NotHeld);
        }
        if e.ledger().timestamp() < o.deadline {
            return Err(Error::NotExpired);
        }
        o.status = Status::Returned;
        let locked: i128 = e.storage().instance().get(&Key::Locked).unwrap();
        e.storage()
            .instance()
            .set(&Key::Locked, &(locked - o.amount));
        save(&e, &id, &o);
        token::TokenClient::new(&e, &o.token).transfer(
            &e.current_contract_address(),
            &o.funding_account,
            &o.amount,
        );
        Ok(())
    }

    pub fn order(e: Env, id: BytesN<32>) -> Option<Order> {
        read(&e, &id).ok()
    }
    pub fn locked(e: Env) -> i128 {
        bump(&e);
        e.storage().instance().get(&Key::Locked).unwrap()
    }
}

#[cfg(test)]
mod test;
