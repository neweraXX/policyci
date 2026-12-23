// The permission `make check` calls guarded: one bot key, one Blend pool, claim and withdraw back to the account only.


// [snippet]
/** Arguments for `add_context_rule` on an OpenZeppelin smart account. */
export function guardedPermission(sdk, options) {
  const { name, pool, botKey, verifier, callGuard, rateLimit, callsPerHour } = options;
  const { xdr, nativeToScVal } = sdk;
  const typed = (type) => (value) => nativeToScVal(value, { type });
  const [address, u32, u64] = ['address', 'u32', 'u64'].map(typed);
  const symbol = (text) => xdr.ScVal.scvSymbol(text);
  const list = (items) => xdr.ScVal.scvVec(items);
  const entry = ([key, val]) => new xdr.ScMapEntry({ key, val });
  const map = (entries) => xdr.ScVal.scvMap(entries.map(entry));
  const struct = (fields) => map(Object.entries(fields).map(([key, val]) => [symbol(key), val]));

  // Positions 0, 1, 2 are the addresses in the call. Pinned, each of them must be this account.
  const claim = struct({
    allowed_request_types: list([]),
    arg_count: u32(3),
    fn_name: symbol('claim'),
    pinned_to_account: list([0, 2].map(u32)),
    requests_arg: u32(0xffffffff), // claim has no request list
  });
  const submit = struct({
    allowed_request_types: list([u32(3)]), // 3: withdraw collateral
    arg_count: u32(4),
    fn_name: symbol('submit'),
    pinned_to_account: list([0, 1, 2].map(u32)),
    requests_arg: u32(3),
  });
  const policies = [
    [callGuard, struct({ functions: list([claim, submit]) })],
    [rateLimit, struct({ max_calls: u32(callsPerHour), window_secs: u64(3600n) })],
  ].map(([contract, settings]) => [address(contract), settings])
    .sort(([a], [b]) => (a.toXDR('hex') < b.toXDR('hex') ? -1 : 1));

  return [
    list([symbol('CallContract'), address(pool)]),
    xdr.ScVal.scvString(name),
    xdr.ScVal.scvVoid(), // no expiry
    list([list([symbol('External'), address(verifier), xdr.ScVal.scvBytes(botKey)])]),
    map(policies),
  ];
}
// [/snippet]
