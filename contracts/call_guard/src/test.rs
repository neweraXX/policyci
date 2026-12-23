extern crate std;

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contractimpl,
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    vec, Address, Bytes, BytesN, Env, Error, IntoVal, Map, String, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint,
    Signer, SmartAccount, SmartAccountError,
};

use crate::contract::{
    CallGuardAccountParams, CallGuardPolicyContract, CallGuardStorageKey, FunctionGuard, Request,
    MAX_FUNCTIONS,
};

#[contract]
struct MockPool;

#[contract]
struct MockOtherContract;

/// The account is the real OZ routing implementation. Only its verifier is a
/// test contract that returns true; policy enforcement is never auth-mocked.
#[contract]
struct RoutingAccount;

#[contractimpl]
impl CustomAccountInterface for RoutingAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: soroban_sdk::crypto::Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for RoutingAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for RoutingAccount {}

#[contract]
struct MockVerifier;

#[contractimpl]
impl MockVerifier {
    pub fn verify(_e: Env, _hash: Bytes, _key: Val, _sig: Val) -> bool {
        true
    }

    pub fn canonicalize_key(e: Env, key: Val) -> Bytes {
        Bytes::try_from_val(&e, &key).unwrap()
    }

    pub fn batch_canonicalize_key(e: Env, keys: Vec<Val>) -> Vec<Bytes> {
        let mut out = Vec::new(&e);
        for key in keys.iter() {
            out.push_back(Bytes::try_from_val(&e, &key).unwrap());
        }
        out
    }
}

fn contract_error(code: u32) -> Error {
    Error::from_contract_error(code)
}

fn claim_guard(e: &Env) -> FunctionGuard {
    FunctionGuard {
        fn_name: Symbol::new(e, "claim"),
        arg_count: 3,
        pinned_to_account: vec![e, 0, 2],
        requests_arg: u32::MAX,
        allowed_request_types: Vec::new(e),
    }
}

fn submit_guard(e: &Env) -> FunctionGuard {
    FunctionGuard {
        fn_name: Symbol::new(e, "submit"),
        arg_count: 4,
        pinned_to_account: vec![e, 0, 1, 2],
        requests_arg: 3,
        // Live config: WithdrawCollateral only.
        allowed_request_types: vec![e, 3],
    }
}

struct RoutingFixture {
    e: Env,
    account: Address,
    pool: Address,
    delegate: Address,
    signer: Signer,
    p0: u32,
    p1: u32,
    p2: u32,
}

impl RoutingFixture {
    fn new() -> Self {
        let e = Env::default();
        // Setup only: add_context_rule and policy install require account auth.
        e.mock_all_auths_allowing_non_root_auth();
        let verifier = e.register(MockVerifier, ());
        let signer = Signer::External(verifier, Bytes::from_array(&e, &[2; 32]));
        let account = e.register(RoutingAccount, ());
        let pool = e.register(MockPool, ());
        let guard = e.register(CallGuardPolicyContract, ());
        let client = stellar_accounts::smart_account::SmartAccountClient::new(&e, &account);

        let add_rule = |name: &str, functions: Option<Vec<FunctionGuard>>| -> u32 {
            let mut policies: Map<Address, Val> = Map::new(&e);
            if let Some(functions) = functions {
                policies.set(
                    guard.clone(),
                    CallGuardAccountParams { functions }.into_val(&e),
                );
            }
            client
                .add_context_rule(
                    &ContextRuleType::CallContract(pool.clone()),
                    &String::from_str(&e, name),
                    &None,
                    &vec![&e, signer.clone()],
                    &policies,
                )
                .id
        };

        let p0 = add_rule("P0", None);
        let p1 = add_rule("P1", Some(vec![&e, claim_guard(&e)]));
        let p2 = add_rule("P2", Some(vec![&e, claim_guard(&e), submit_guard(&e)]));
        let delegate = Address::generate(&e);
        // From this point on every check uses the real account routing path.
        e.set_auths(&[]);
        Self {
            e,
            account,
            pool,
            delegate,
            signer,
            p0,
            p1,
            p2,
        }
    }

    fn context(&self, function: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: self.pool.clone(),
            fn_name: Symbol::new(&self.e, function),
            args,
        })
    }

    fn claim(&self, destination: &Address) -> Context {
        let ids: Vec<u32> = vec![&self.e, 6];
        self.context(
            "claim",
            (self.account.clone(), ids, destination.clone()).into_val(&self.e),
        )
    }

    fn submit(&self, destination: &Address, request_types: &[u32]) -> Context {
        let mut requests: Vec<Request> = Vec::new(&self.e);
        for request_type in request_types {
            requests.push_back(Request {
                address: Address::generate(&self.e),
                amount: 10_000_000,
                request_type: *request_type,
            });
        }
        self.context(
            "submit",
            (
                self.account.clone(),
                self.account.clone(),
                destination.clone(),
                requests,
            )
                .into_val(&self.e),
        )
    }

    fn check(&self, rule_id: u32, context: Context) -> Result<(), u32> {
        let signatures = AuthPayload {
            context_rule_ids: vec![&self.e, rule_id],
            signers: Map::from_array(
                &self.e,
                [(self.signer.clone(), Bytes::from_array(&self.e, &[9; 64]))],
            ),
        };
        let payload = BytesN::from_array(&self.e, &[7; 32]);
        match self.e.try_invoke_contract_check_auth::<Error>(
            &self.account,
            &payload,
            signatures.into_val(&self.e),
            &vec![&self.e, context],
        ) {
            Ok(()) => Ok(()),
            Err(Ok(error)) => Err(error.get_code()),
            Err(Err(_)) => Err(u32::MAX),
        }
    }

    fn check_without_signature(&self, rule_id: u32, context: Context) -> Result<(), u32> {
        let signatures = AuthPayload {
            context_rule_ids: vec![&self.e, rule_id],
            signers: Map::new(&self.e),
        };
        match self.e.try_invoke_contract_check_auth::<Error>(
            &self.account,
            &BytesN::from_array(&self.e, &[7; 32]),
            signatures.into_val(&self.e),
            &vec![&self.e, context],
        ) {
            Ok(()) => Ok(()),
            Err(Ok(error)) => Err(error.get_code()),
            Err(Err(_)) => Err(u32::MAX),
        }
    }

    fn check_contexts(&self, rule_ids: Vec<u32>, contexts: Vec<Context>) -> Result<(), u32> {
        let signatures = AuthPayload {
            context_rule_ids: rule_ids,
            signers: Map::from_array(
                &self.e,
                [(self.signer.clone(), Bytes::from_array(&self.e, &[9; 64]))],
            ),
        };
        match self.e.try_invoke_contract_check_auth::<Error>(
            &self.account,
            &BytesN::from_array(&self.e, &[7; 32]),
            signatures.into_val(&self.e),
            &contexts,
        ) {
            Ok(()) => Ok(()),
            Err(Ok(error)) => Err(error.get_code()),
            Err(Err(_)) => Err(u32::MAX),
        }
    }
}

struct DirectFixture {
    e: Env,
    client: crate::contract::CallGuardPolicyContractClient<'static>,
    policy: Address,
    account: Address,
    pool: Address,
    rule: ContextRule,
}

impl DirectFixture {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        let policy = e.register(CallGuardPolicyContract, ());
        let client = crate::contract::CallGuardPolicyContractClient::new(&e, &policy);
        let account = Address::generate(&e);
        let pool = e.register(MockPool, ());
        let rule = ContextRule {
            id: 1,
            context_type: ContextRuleType::CallContract(pool.clone()),
            name: String::from_str(&e, "direct"),
            signers: vec![
                &e,
                Signer::External(Address::generate(&e), Bytes::from_array(&e, &[2; 32])),
            ],
            signer_ids: vec![&e, 0],
            policies: vec![&e, policy.clone()],
            policy_ids: vec![&e, 0],
            valid_until: None,
        };
        Self {
            e,
            client,
            policy,
            account,
            pool,
            rule,
        }
    }

    fn new_without_auth() -> Self {
        let e = Env::default();
        let policy = e.register(CallGuardPolicyContract, ());
        let client = crate::contract::CallGuardPolicyContractClient::new(&e, &policy);
        let account = Address::generate(&e);
        let pool = e.register(MockPool, ());
        let rule = ContextRule {
            id: 1,
            context_type: ContextRuleType::CallContract(pool.clone()),
            name: String::from_str(&e, "direct"),
            signers: vec![
                &e,
                Signer::External(Address::generate(&e), Bytes::from_array(&e, &[2; 32])),
            ],
            signer_ids: vec![&e, 0],
            policies: vec![&e, policy.clone()],
            policy_ids: vec![&e, 0],
            valid_until: None,
        };
        Self {
            e,
            client,
            policy,
            account,
            pool,
            rule,
        }
    }

    fn params(&self, functions: Vec<FunctionGuard>) -> CallGuardAccountParams {
        CallGuardAccountParams { functions }
    }

    fn claim_context(&self, destination: &Address) -> Context {
        let ids: Vec<u32> = vec![&self.e, 6];
        Context::Contract(ContractContext {
            contract: self.pool.clone(),
            fn_name: Symbol::new(&self.e, "claim"),
            args: (self.account.clone(), ids, destination.clone()).into_val(&self.e),
        })
    }

    fn enforce(&self, context: Context) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
        match self
            .client
            .try_enforce(&context, &self.rule.signers, &self.rule, &self.account)
        {
            Ok(Ok(())) => Ok(()),
            Ok(Err(_)) => panic!("conversion"),
            Err(error) => Err(error),
        }
    }
}

// The first eight behavior tests use the real account __check_auth -> do_check_auth
// -> selected rule -> policy enforce path, with auth mocking already disabled.
#[test]
fn valid_claim_passes_through_real_routing() {
    let f = RoutingFixture::new();
    assert_eq!(f.check(f.p1, f.claim(&f.account)), Ok(()));
}

#[test]
fn claim_redirected_to_delegate_is_blocked() {
    let f = RoutingFixture::new();
    assert_eq!(f.check(f.p1, f.claim(&f.delegate)), Err(3306));
}

#[test]
fn submit_withdraw_to_delegate_is_blocked() {
    let f = RoutingFixture::new();
    assert_eq!(f.check(f.p2, f.submit(&f.delegate, &[3])), Err(3306));
}

#[test]
fn submit_withdraw_to_self_is_blocked_by_request_type_when_not_allowed() {
    let f = RoutingFixture::new();
    // P1 is the live claim-only configuration, so submit is not allowlisted.
    assert_eq!(f.check(f.p1, f.submit(&f.account, &[3])), Err(3304));
}

#[test]
fn submit_allowed_withdraw_to_self_passes() {
    let f = RoutingFixture::new();
    assert_eq!(f.check(f.p2, f.submit(&f.account, &[3])), Ok(()));
}

#[test]
fn unlisted_function_is_blocked() {
    let f = RoutingFixture::new();
    let context = f.context("set_admin", (Address::generate(&f.e),).into_val(&f.e));
    assert_eq!(f.check(f.p1, context), Err(3304));
}

#[test]
fn wrong_argument_count_is_blocked() {
    let f = RoutingFixture::new();
    let context = f.context(
        "claim",
        (f.account.clone(), f.account.clone()).into_val(&f.e),
    );
    assert_eq!(f.check(f.p1, context), Err(3305));
}

#[test]
fn malformed_pinned_argument_is_blocked() {
    let f = RoutingFixture::new();
    let ids: Vec<u32> = vec![&f.e, 6];
    let context = f.context("claim", (f.account.clone(), ids, 7u32).into_val(&f.e));
    assert_eq!(f.check(f.p1, context), Err(3309));
}

#[test]
fn no_signer_is_rejected_by_policy_on_the_routing_path() {
    let f = RoutingFixture::new();
    assert_eq!(
        f.check_without_signature(f.p1, f.claim(&f.account)),
        Err(3303)
    );
}

#[test]
fn two_contexts_are_checked_against_their_matching_rules() {
    let f = RoutingFixture::new();
    let contexts = vec![&f.e, f.claim(&f.account), f.submit(&f.account, &[3])];
    assert_eq!(f.check_contexts(vec![&f.e, f.p1, f.p2], contexts), Ok(()));

    let wrong_context_order = vec![&f.e, f.submit(&f.account, &[3]), f.claim(&f.account)];
    assert_eq!(
        f.check_contexts(vec![&f.e, f.p1, f.p2], wrong_context_order),
        Err(3304)
    );
}

#[test]
fn empty_request_vec_is_allowed() {
    let f = RoutingFixture::new();
    assert_eq!(f.check(f.p2, f.submit(&f.account, &[])), Ok(()));
}

#[test]
fn request_vec_checks_later_items_after_a_valid_item() {
    let f = RoutingFixture::new();
    // The valid WithdrawCollateral request is first; the later Borrow request
    // must still be checked and rejected.
    assert_eq!(f.check(f.p2, f.submit(&f.account, &[3, 4])), Err(3307));
}

#[test]
fn request_vec_at_a_reasonable_long_boundary_is_checked() {
    let f = RoutingFixture::new();
    let request_types = [3u32; 16];
    assert_eq!(f.check(f.p2, f.submit(&f.account, &request_types)), Ok(()));
}

#[test]
fn rule_bypass_is_a_known_configuration_path_not_a_guard_failure() {
    let f = RoutingFixture::new();
    // The same signer can select P0, which intentionally has no call_guard.
    // This is the documented configuration bypass; P1 remains guarded.
    assert_eq!(f.check(f.p0, f.claim(&f.delegate)), Ok(()));
    assert_eq!(f.check(f.p1, f.claim(&f.account)), Ok(()));
}

#[test]
fn unknown_signer_is_rejected_by_account_routing() {
    let f = RoutingFixture::new();
    let other = Signer::External(
        f.e.register(MockVerifier, ()),
        Bytes::from_array(&f.e, &[5; 32]),
    );
    let signatures = AuthPayload {
        context_rule_ids: vec![&f.e, f.p1],
        signers: Map::from_array(&f.e, [(other, Bytes::from_array(&f.e, &[9; 64]))]),
    };
    let result = f.e.try_invoke_contract_check_auth::<Error>(
        &f.account,
        &BytesN::from_array(&f.e, &[7; 32]),
        signatures.into_val(&f.e),
        &vec![&f.e, f.claim(&f.account)],
    );
    assert!(result.is_err());
}

#[test]
fn muxed_address_is_rejected_as_a_malformed_pinned_argument() {
    let f = RoutingFixture::new();
    let ids: Vec<u32> = vec![&f.e, 6];
    let muxed = soroban_sdk::MuxedAddress::from_str(
        &f.e,
        "MA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAAAAAAAAAPCICBKU",
    );
    let context = f.context("claim", (f.account.clone(), ids, muxed).into_val(&f.e));
    assert_eq!(f.check(f.p1, context), Err(3309));
}

#[test]
fn every_ambiguous_install_configuration_is_rejected_with_3310() {
    let f = DirectFixture::new();
    let invalid = |functions: Vec<FunctionGuard>| {
        let result = f
            .client
            .try_install(&f.params(functions), &f.rule, &f.account);
        assert_eq!(result.unwrap_err().unwrap(), contract_error(3310));
    };

    invalid(Vec::new(&f.e));

    invalid(vec![&f.e, claim_guard(&f.e), claim_guard(&f.e)]);

    let mut out_of_range = claim_guard(&f.e);
    out_of_range.pinned_to_account = vec![&f.e, 3];
    invalid(vec![&f.e, out_of_range]);

    let mut duplicate_pin = claim_guard(&f.e);
    duplicate_pin.pinned_to_account = vec![&f.e, 0, 0];
    invalid(vec![&f.e, duplicate_pin]);

    let mut request_out_of_range = submit_guard(&f.e);
    request_out_of_range.requests_arg = 4;
    invalid(vec![&f.e, request_out_of_range]);

    let mut request_is_pinned = submit_guard(&f.e);
    request_is_pinned.requests_arg = 0;
    invalid(vec![&f.e, request_is_pinned]);

    let mut request_types_empty = submit_guard(&f.e);
    request_types_empty.allowed_request_types = Vec::new(&f.e);
    invalid(vec![&f.e, request_types_empty]);

    let mut unused_request_types = claim_guard(&f.e);
    unused_request_types.allowed_request_types = vec![&f.e, 3];
    invalid(vec![&f.e, unused_request_types]);
}

#[test]
fn install_and_uninstall_require_account_auth_without_auth_mocks() {
    let f = DirectFixture::new_without_auth();
    let install = f.client.try_install(
        &f.params(vec![&f.e, claim_guard(&f.e)]),
        &f.rule,
        &f.account,
    );
    assert!(install.is_err());

    let uninstall = f.client.try_uninstall(&f.rule, &f.account);
    assert!(uninstall.is_err());
}

#[test]
fn uninstall_removes_config_and_install_can_restore_it() {
    let f = DirectFixture::new();
    let params = f.params(vec![&f.e, claim_guard(&f.e)]);
    f.client.install(&params, &f.rule, &f.account);
    assert_eq!(
        f.client.get_config(&f.account, &f.rule.id),
        Some(params.functions.clone())
    );

    f.client.uninstall(&f.rule, &f.account);
    assert_eq!(f.client.get_config(&f.account, &f.rule.id), None);

    f.client.install(&params, &f.rule, &f.account);
    assert_eq!(
        f.client.get_config(&f.account, &f.rule.id),
        Some(params.functions)
    );
}

#[test]
fn account_and_rule_configurations_do_not_mix() {
    let f = DirectFixture::new();
    let account_two = Address::generate(&f.e);
    let rule_two = ContextRule {
        id: 2,
        ..f.rule.clone()
    };
    let first = vec![&f.e, claim_guard(&f.e)];
    let second = vec![&f.e, submit_guard(&f.e)];

    f.client
        .install(&f.params(first.clone()), &f.rule, &f.account);
    f.client
        .install(&f.params(second.clone()), &rule_two, &account_two);

    assert_eq!(f.client.get_config(&f.account, &f.rule.id), Some(first));
    assert_eq!(
        f.client.get_config(&account_two, &rule_two.id),
        Some(second)
    );
    assert_eq!(f.client.get_config(&account_two, &f.rule.id), None);
    assert_eq!(f.client.get_config(&f.account, &rule_two.id), None);
}

#[test]
fn install_and_successful_enforce_extend_config_ttl() {
    let f = DirectFixture::new();
    let params = f.params(vec![&f.e, claim_guard(&f.e)]);
    let key = CallGuardStorageKey::Functions(f.account.clone(), f.rule.id);

    f.client.install(&params, &f.rule, &f.account);
    let installed_at = f.e.ledger().sequence();
    let ttl_after_install =
        f.e.as_contract(&f.policy, || f.e.storage().persistent().get_ttl(&key));
    assert!(ttl_after_install > 500_000);

    f.e.ledger().set_sequence_number(installed_at + 501_121);
    let ttl_before_enforce =
        f.e.as_contract(&f.policy, || f.e.storage().persistent().get_ttl(&key));
    assert!(ttl_before_enforce < ttl_after_install);
    assert_eq!(f.enforce(f.claim_context(&f.account)), Ok(()));

    let ttl_after_enforce =
        f.e.as_contract(&f.policy, || f.e.storage().persistent().get_ttl(&key));
    assert!(ttl_after_enforce > ttl_before_enforce);
}

#[test]
fn not_installed_and_double_install_keep_the_original_codes() {
    let f = DirectFixture::new();
    let destination = f.account.clone();
    let context = f.claim_context(&destination);
    let before_install = f.enforce(context);
    assert_eq!(before_install.unwrap_err().unwrap(), contract_error(3300));

    f.client.install(
        &f.params(vec![&f.e, claim_guard(&f.e)]),
        &f.rule,
        &f.account,
    );
    let second = f.client.try_install(
        &f.params(vec![&f.e, claim_guard(&f.e)]),
        &f.rule,
        &f.account,
    );
    assert_eq!(second.unwrap_err().unwrap(), contract_error(3301));
}

#[test]
fn wrong_context_and_other_contract_keep_not_allowed_code() {
    let f = DirectFixture::new();
    f.client.install(
        &f.params(vec![&f.e, claim_guard(&f.e)]),
        &f.rule,
        &f.account,
    );
    let other = Context::Contract(ContractContext {
        contract: f.e.register(MockOtherContract, ()),
        fn_name: Symbol::new(&f.e, "claim"),
        args: (f.account.clone(), vec![&f.e, 6u32], f.account.clone()).into_val(&f.e),
    });
    let result = f.enforce(other);
    assert_eq!(result.unwrap_err().unwrap(), contract_error(3303));
}

#[test]
fn only_call_contract_and_function_count_limits_keep_their_codes() {
    let f = DirectFixture::new();
    let default_rule = ContextRule {
        context_type: ContextRuleType::Default,
        ..f.rule.clone()
    };
    let only_call = f
        .client
        .try_install(&f.params(Vec::new(&f.e)), &default_rule, &f.account);
    assert_eq!(only_call.unwrap_err().unwrap(), contract_error(3302));

    let mut too_many = Vec::new(&f.e);
    for _ in 0..=MAX_FUNCTIONS {
        too_many.push_back(claim_guard(&f.e));
    }
    let too_many_result = f
        .client
        .try_install(&f.params(too_many), &f.rule, &f.account);
    assert_eq!(too_many_result.unwrap_err().unwrap(), contract_error(3308));
}
