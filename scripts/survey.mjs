#!/usr/bin/env node
// Counts what permissions testnet accounts were given in the days the RPC still keeps (about a week). Reads events only.
// Prints totals and never an address: a list of open accounts would be a list of targets.
//   NET=1 scripts/noderun.sh node scripts/survey.mjs        a few minutes
import { strangersPermissions } from './strangers.mjs';

const { ledgers, ours, others, delegated } = await strangersPermissions();
const accounts = (list) => new Set(list.map(({ account }) => account)).size;
const open = delegated.filter(({ signers, policies: attached }) => signers === 1 && !attached.length);
console.log(JSON.stringify({
  network: 'testnet', ledgers, our_own_accounts_left_out: ours,
  accounts_given_any_permission: accounts(others),
  accounts_given_a_permission_on_another_contract: accounts(delegated),
  accounts_where_one_key_alone_may_call_that_whole_contract_with_no_policy: accounts(open),
  contracts_opened_that_way: new Set(open.map(({ target }) => target)).size,
}, null, 2));
