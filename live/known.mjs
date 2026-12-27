// Code and contracts these checks understand, by WASM hash and address. Works in Node and the browser.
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
  // Public builds of OpenZeppelin's own contracts, most from stellar/smart-account-kit: see scripts/known-builds.txt.
  '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a': 'account',
  'e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76': 'verifier',
  '60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477': 'verifier',
  'cb6c0bd9cd06abba05f924ff4157b41aa1dd3891803c7c93b3b158e20986e592': 'threshold',
  'e41b563c4454f5a6742acfa6d44e1ece96d443bb5f40efddd6ed05180210219a': 'spending_limit',
  '203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f': 'account',
  '9c73d4810201c8becec8bedb88bad888ae7b53eb6a0dadb120ac2276527a37a8': 'threshold',
  '2f3a00fd045e93f19d9cfc5b76c84954f6f8cf2ab4c2bdd5f075f5be7a2df027': 'spending_limit',
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1': 'account',
  'c373c9df31dc98831684786806399a0d5ca1095ebc392387fab2f54df998ba60': 'verifier',
  '0421953fa905fe42b684b3c4c19964e6551c64a5a32675c7c3c8c655380681f3': 'verifier',
  'f72a11de6e2d5d2495d98fe61e04cd13544e64156a5a3be83ef8c2e403d14a94': 'threshold',
  '9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189': 'spending_limit',
  '223a4d56afb6c75f251e559d973e6f0b7893b300d3a67337714c4ee06cf71c2c': 'account',
  '4eb1b3afb428ee981157b421867907536fec126e0ba1ea1beadfa74e83a7a88e': 'account',
  '2346d486a8ac4620fbf679af354fd0a5aade37050872caf7c59be4dbca1c5c64': 'verifier',
});

export const BLEND_POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';
export const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

// Tokens with seven decimals, so their amounts can be written out. An address belongs to one network only.
export const TOKENS = Object.freeze({
  [XLM]: 'XLM',
  CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: 'XLM', // mainnet
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: 'USDC', // mainnet, issued by Circle
});

export const contractName = (address) => (address === BLEND_POOL ? 'the Blend pool' : TOKENS[address] ?? address);
