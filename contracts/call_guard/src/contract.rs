//! A narrow, unaudited policy for protecting an OZ `CallContract` rule.
//!
//! The policy allowlists function names, pins selected top-level `Address`
//! arguments to the smart account, and optionally checks every `request_type`
//! in one `Vec<Request>` argument. It does not inspect `Request.address` or
//! `Request.amount` and it does not provide MuxedAddress support.

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Env, Symbol,
    TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

pub const MAX_FUNCTIONS: u32 = 16;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FunctionGuard {
    pub fn_name: Symbol,
    /// The exact argument count; positions are otherwise ambiguous.
    pub arg_count: u32,
    /// Top-level argument positions that must be the smart account Address.
    pub pinned_to_account: Vec<u32>,
    /// The `Vec<Request>` argument position; `u32::MAX` means “not used”.
    pub requests_arg: u32,
    /// Allowed `request_type` values for every request in that argument.
    pub allowed_request_types: Vec<u32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallGuardAccountParams {
    pub functions: Vec<FunctionGuard>,
}

/// The subset of Blend Request needed by this policy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Request {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
pub enum CallGuardStorageKey {
    Functions(Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum CallGuardError {
    /// The rule has no installed call-guard configuration.
    NotInstalled = 3300,
    /// A configuration already exists for this account and rule.
    AlreadyInstalled = 3301,
    /// Installation is only valid for a CallContract rule.
    OnlyCallContractAllowed = 3302,
    /// The signer, context variant, or target contract is not admissible.
    NotAllowed = 3303,
    /// The called function is absent from the allowlist.
    FunctionNotAllowed = 3304,
    /// The called function has the wrong number of arguments.
    ArgCountMismatch = 3305,
    /// A pinned Address argument is not the smart account.
    ArgNotPinnedToAccount = 3306,
    /// A Request has a request_type outside the allowlist.
    RequestTypeNotAllowed = 3307,
    /// The installation contains more than MAX_FUNCTIONS entries.
    TooManyFunctions = 3308,
    /// An argument could not be decoded as the required Soroban value.
    MalformedArg = 3309,
    /// The installation contains an ambiguous or internally inconsistent configuration.
    InvalidConfig = 3310,
}

const DAY_IN_LEDGERS: u32 = 17_280;
const EXTEND: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = EXTEND - DAY_IN_LEDGERS;

fn load(e: &Env, rule_id: u32, account: &Address) -> Vec<FunctionGuard> {
    let key = CallGuardStorageKey::Functions(account.clone(), rule_id);
    let value: Option<Vec<FunctionGuard>> = e.storage().persistent().get(&key);
    match value {
        Some(functions) => {
            e.storage().persistent().extend_ttl(&key, THRESHOLD, EXTEND);
            functions
        }
        None => panic_with_error!(e, CallGuardError::NotInstalled),
    }
}

/// Rejects configurations whose effect would differ from what they appear to say.
fn is_valid(guard: &FunctionGuard) -> bool {
    let pins = &guard.pinned_to_account;
    for (index, position) in pins.iter().enumerate() {
        if position >= guard.arg_count || pins.first_index_of(position) != Some(index as u32) {
            return false;
        }
    }
    if guard.requests_arg == u32::MAX {
        return guard.allowed_request_types.is_empty();
    }
    guard.requests_arg < guard.arg_count
        && !pins.contains(guard.requests_arg)
        && !guard.allowed_request_types.is_empty()
}

fn validate_config(e: &Env, functions: &Vec<FunctionGuard>) {
    let mut names: Vec<Symbol> = Vec::new(e);
    for guard in functions.iter() {
        if !is_valid(&guard) || names.contains(&guard.fn_name) {
            panic_with_error!(e, CallGuardError::InvalidConfig)
        }
        names.push_back(guard.fn_name);
    }
    if names.is_empty() {
        panic_with_error!(e, CallGuardError::InvalidConfig)
    }
}

#[contract]
pub struct CallGuardPolicyContract;

#[contractimpl]
impl Policy for CallGuardPolicyContract {
    type AccountParams = CallGuardAccountParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if authenticated_signers.is_empty() {
            panic_with_error!(e, CallGuardError::NotAllowed)
        }

        let functions = load(e, context_rule.id, &smart_account);
        let ContextRuleType::CallContract(target) = &context_rule.context_type else {
            panic_with_error!(e, CallGuardError::NotAllowed)
        };
        let Context::Contract(ContractContext {
            contract,
            fn_name,
            args,
        }) = context
        else {
            panic_with_error!(e, CallGuardError::NotAllowed)
        };
        if &contract != target {
            panic_with_error!(e, CallGuardError::NotAllowed)
        }

        let mut found: Option<FunctionGuard> = None;
        for guard in functions.iter() {
            if guard.fn_name == fn_name {
                found = Some(guard);
                break;
            }
        }
        let Some(guard) = found else {
            panic_with_error!(e, CallGuardError::FunctionNotAllowed)
        };
        if args.len() != guard.arg_count {
            panic_with_error!(e, CallGuardError::ArgCountMismatch)
        }

        for position in guard.pinned_to_account.iter() {
            let address: Option<Address> = args
                .get(position)
                .and_then(|value| Address::try_from_val(e, &value).ok());
            match address {
                Some(address) if address == smart_account => {}
                Some(_) => panic_with_error!(e, CallGuardError::ArgNotPinnedToAccount),
                None => panic_with_error!(e, CallGuardError::MalformedArg),
            }
        }

        if guard.requests_arg != u32::MAX {
            let requests: Vec<Val> = args
                .get(guard.requests_arg)
                .and_then(|value| Vec::<Val>::try_from_val(e, &value).ok())
                .unwrap_or_else(|| panic_with_error!(e, CallGuardError::MalformedArg));
            for value in requests.iter() {
                let request = Request::try_from_val(e, &value)
                    .unwrap_or_else(|_| panic_with_error!(e, CallGuardError::MalformedArg));
                if !guard.allowed_request_types.contains(request.request_type) {
                    panic_with_error!(e, CallGuardError::RequestTypeNotAllowed)
                }
            }
        }
    }

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, CallGuardError::OnlyCallContractAllowed)
        }

        let key = CallGuardStorageKey::Functions(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, CallGuardError::AlreadyInstalled)
        }
        if install_params.functions.len() > MAX_FUNCTIONS {
            panic_with_error!(e, CallGuardError::TooManyFunctions)
        }
        validate_config(e, &install_params.functions);
        e.storage()
            .persistent()
            .set(&key, &install_params.functions);
        e.storage().persistent().extend_ttl(&key, THRESHOLD, EXTEND);
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = CallGuardStorageKey::Functions(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, CallGuardError::NotInstalled)
        }
        e.storage().persistent().remove(&key);
    }
}

#[contractimpl]
impl CallGuardPolicyContract {
    /// The installed configuration, for tools that inspect an account. Needs no authorization.
    pub fn get_config(e: Env, account: Address, rule_id: u32) -> Option<Vec<FunctionGuard>> {
        let key = CallGuardStorageKey::Functions(account, rule_id);
        e.storage().persistent().get(&key)
    }
}
