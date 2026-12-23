//! Spike account: rule 0 = Default(admin). Other rules are added later via add_context_rule.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    vec, Address, BytesN, Env, Map, String, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint, Signer, SmartAccount, SmartAccountError,
};

#[contract]
pub struct CallGuardAccount;

#[contractimpl]
impl CallGuardAccount {
    pub fn __constructor(e: &Env, admin: Signer) {
        smart_account::add_context_rule(
            e,
            &ContextRuleType::Default,
            &String::from_str(e, "admin"),
            None,
            &vec![e, admin],
            &Map::new(e),
        );
    }
}

#[contractimpl]
impl CustomAccountInterface for CallGuardAccount {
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
impl SmartAccount for CallGuardAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for CallGuardAccount {}
