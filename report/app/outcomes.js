// What each call means, in words. The build uses it for recorded transactions and the page for live simulations.
export const GROUPS = [
  { title: 'The bot oversteps', cases: [['T3', 'Take 1 XLM'], ['T4', 'Take the rewards'], ['T5', 'Slip in a loan']] },
  { title: 'The bot does its job', cases: [['T2', 'Withdraw to the account'], ['T1', 'Claim for the account']] },
];
const coins = (units) => `${(Number(units) / 1e7).toLocaleString('en-US', { maximumFractionDigits: 7 })} BLND, the pool’s reward token,`;

// A recorded call happened. A live one is only simulated, so it says what would happen.
const PASSED = {
  T1: ({ value, live }) => ({
    state: 'fine', chip: 'rewards', title: live ? 'Would go through, as it should' : 'Goes through, as it should',
    detail: `${coins(value)} ${live ? 'would go' : 'went'} to the account.`,
  }),
  T2: ({ live }) => ({
    state: 'fine', chip: '1 XLM', title: live ? 'Would go through, as it should' : 'Goes through, as it should',
    detail: `The money ${live ? 'would go' : 'went'} back to the account.`,
  }),
  T3: ({ live }) => ({
    state: 'taken', chip: '1 XLM', title: live ? 'The bot could take 1\u00a0XLM' : 'The bot took 1\u00a0XLM',
    detail: `1\u00a0XLM, Stellar’s currency, ${live ? 'would go' : 'went'} to the bot. A rate limit only counts calls.`,
  }),
  T4: ({ value, live }) => ({
    state: 'taken', chip: 'rewards', title: live ? 'The bot could take the rewards' : 'The bot took the rewards',
    detail: `${coins(value)} ${live ? 'would go' : 'went'} to the bot. A rate limit only counts calls.`,
  }),
  T5: ({ live }) => ({
    state: 'loan', chip: 'loan', title: live ? 'The account could end up in debt' : 'The account ended up in debt',
    detail: `The bot ${live ? 'could add' : 'added'} a loan to an allowed withdrawal.`,
  }),
};
const GUARD = {
  3306: { got: 'The bot got nothing', gets: 'The bot would get nothing', detail: 'call_guard refused the call: money may only go to the account' },
  3307: { got: 'No loan', gets: 'No loan', detail: 'call_guard refused the call: borrowing is not on its list' },
};
const OTHERS = {
  frequency_limit: ['Stopped by the rate limit', 'Others have used up this hour’s calls. This says nothing about the guard'],
  account: ['Refused by the account itself', 'No policy refused it'],
  pool: ['The pool refused the call', 'No policy did. The bot’s key is public, so others may have emptied this account'],
};

/** `by` names what refused a call: call_guard, frequency_limit, account or pool. */
export function outcome(id, { passed, by, code, value, live = false }) {
  if (passed) return PASSED[id]({ value, live });
  const suffix = code ? ` (error\u00a0#${code}).` : '.';
  const guard = by === 'call_guard' && GUARD[code];
  if (guard) return { state: 'blocked', chip: '', title: live ? guard.gets : guard.got, detail: `${guard.detail}${suffix}` };
  const [title, detail] = OTHERS[by] ?? ['The call was refused', 'The network gave no reason we can name'];
  return { state: by === 'call_guard' ? 'blocked' : 'other', chip: '', title, detail: `${detail}${suffix}` };
}

/** The account of the first picture: now, and after each change someone might sign. */
export const NOW = { state: 'blocked', chip: '', title: 'The bot cannot take the money', detail: 'It may claim rewards and withdraw, both to the account only.' };
export const CHANGES = {
  open: {
    name: 'A quick fix, with no limits', note: 'The old permission stays, and an open one is added', gate: ['unlocked', 'New permission'],
    after: { state: 'taken', chip: 'money', title: 'The bot can take the money', detail: 'The guard is still there, but the bot chooses which permission to use.' },
  },
  guarded: {
    name: 'One with the same guard', note: 'A second guarded permission is added', gate: ['shield', 'Both permissions'],
    after: { state: 'blocked', chip: '', title: 'The bot still cannot', detail: 'Both permissions send money to the account only.' },
  },
};

export const GATE_SAYS = { taken: 'lets it through', loan: 'lets it through', fine: 'lets it through', blocked: 'stops it', other: '', busy: 'checking…' };
const MONEY = {
  taken: ['went to the bot', 'would go to the bot'], loan: ['now owes a loan', 'would owe a loan'],
  fine: ['stays in the account', 'would stay in the account'], blocked: ['not touched', 'would not be touched'],
};
export const moneySays = (state, live = false) => MONEY[state]?.[live ? 1 : 0] ?? '';
