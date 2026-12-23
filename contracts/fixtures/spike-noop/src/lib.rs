#![no_std]
use soroban_sdk::{contract, contractimpl, Address, Env};

/// Root contract that authenticates `who` but performs NO transfer.
/// Used to reproduce OZ stellar-contracts#908 (declared != executed).
#[contract]
pub struct NoopRoot;

#[contractimpl]
impl NoopRoot {
    pub fn run(_e: Env, who: Address) {
        who.require_auth();
    }
}
