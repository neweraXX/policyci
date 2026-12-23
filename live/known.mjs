// Code and contracts these checks understand, by WASM hash and testnet address. Works in Node and the browser.
export const KNOWN_WASM = Object.freeze({
  '4997012a4008c22034feece77ced1b40cda7cb6be240c8f42916a5998a4380bf': 'account',
  faf86412ba0e0dea64f9c5b5d10eb1cd39ac5560a25b3322d97fce0fb00685c1: 'account',
  '66349418de600dfcea1afc6562a7626b08f9479f6c2d3447fdd9dcac71ec32ee': 'account',
  e52f9ec4ab5ba4960a6a22f9e3506e1f0e08dc8e289fba54ce43c5812e1b5d29: 'verifier',
  '4b3fa0b47712c2565490bb452857f207362ee52c8c8b60733170924985a971df': 'verifier',
  '96b51fd0c67c146c526f607a6b84b37417be25efb2d19fc000caf26e4b0195f5': 'spending_limit',
  e4c6204327458bb9242098f46e4653b6dff380b112527f43131a5b4a879fccd2: 'spending_limit',
  efec9c5cf9043dfa0c3a9278269107ddabec6c2d32ca3d3c1a8a688591cdbfd0: 'recipient_guard',
  dec1113ac3b651f1239cfb8ac356ea066fb8325ef20a9aa8a1c3827885bfe852: 'frequency_limit',
  d1b1cf479f7c6e78157f25ab51d996e2cdfad45173204bf669f31d577ec61038: 'call_guard',
  '865381d517bf310dbd094ce8ac328bbde8ce8d9f80557033eaa257cd0eb7faa7': 'call_guard', // first testnet build
});

export const BLEND_POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';
export const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

export const contractName = (address) => ({ [BLEND_POOL]: 'the Blend pool', [XLM]: 'XLM' }[address] ?? address);
