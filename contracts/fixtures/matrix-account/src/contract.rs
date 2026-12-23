//! Spike account: 3 context rules.
//!  id0 Default            signer=admin           no policy
//!  id1 CallContract(token) signer=agent          policy=spending_limit
//!  id2 CallContract(noop)  signer=agent          no policy
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    vec, Address, BytesN, MuxedAddress, Env, IntoVal, Map, String, Symbol, Val, Vec,
};
use stellar_accounts::{
    policies::{recipient_guard::RecipientGuardAccountParams, spending_limit::SpendingLimitAccountParams},
    smart_account::{
        self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint, Signer, SmartAccount,
        SmartAccountError,
    },
};

#[contract]
pub struct SpikeAccount;

#[contractimpl]
impl SpikeAccount {
    pub fn __constructor(
        e: &Env,
        admin: Signer,
        agent: Signer,
        token: Address,
        noop: Address,
        policy: Address,
        guard: Address,
        allowed: Address,
        limit: i128,
        period_ledgers: u32,
        mode: u32,
    ) {
        smart_account::add_context_rule(
            e,
            &ContextRuleType::Default,
            &String::from_str(e, "admin"),
            None,
            &vec![e, admin],
            &Map::new(e),
        );
        let mut policies: Map<Address, Val> = Map::new(e);
        // mode bit0 = spending_limit, bit1 = recipient_guard; 0 = raw key, no policy
        if mode & 1 != 0 {
            policies.set(policy, SpendingLimitAccountParams { spending_limit: limit, period_ledgers }.into_val(e));
        }
        if mode & 2 != 0 {
            policies.set(guard, RecipientGuardAccountParams { recipients: vec![e, MuxedAddress::from(allowed)] }.into_val(e));
        }
        smart_account::add_context_rule(
            e,
            &ContextRuleType::CallContract(token),
            &String::from_str(e, "agent-token"),
            None,
            &vec![e, agent.clone()],
            &policies,
        );
        smart_account::add_context_rule(
            e,
            &ContextRuleType::CallContract(noop),
            &String::from_str(e, "agent-noop"),
            None,
            &vec![e, agent],
            &Map::new(e),
        );
    }
}

#[contractimpl]
impl CustomAccountInterface for SpikeAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for SpikeAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for SpikeAccount {}
