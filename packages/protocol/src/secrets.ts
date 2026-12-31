// Common formats only. It cannot find every secret, so agents are also told not to report any. Each pattern follows the real
// shape of its secret: names such as `pk_customer_orders` or `npm_config_registry` are ordinary words here.
const TOKENS = [
  String.raw`(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}`, String.raw`sk-(?=[\w-]{0,200}\d)(?=[\w-]{0,200}[A-Z])[\w-]{20,}`,
  'gh[pousr]_[A-Za-z0-9]{30,}', String.raw`github_pat_\w{30,}`, String.raw`glpat-[\w-]{20,}`, String.raw`(?:xox[a-z]|xapp)-[\w-]{10,}`,
  'lin_api_[A-Za-z0-9]{20,}', 'npm_[A-Za-z0-9]{36}', 'hf_[A-Za-z0-9]{30,}', String.raw`tb[acdirs]_[\w-]{40,}`, 'A(?:KIA|SIA)[0-9A-Z]{16}',
  String.raw`AIza[\w-]{35}`, String.raw`GOCSPX-[\w-]{20,}`, String.raw`ya29\.[\w-]{20,}`, 'whsec_[A-Za-z0-9+/=]{20,}', 'dop_v1_[0-9a-f]{40,}',
  String.raw`ATATT[\w=-]{20,}`, String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`, 're_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}', 'AccountKey=[A-Za-z0-9+/=]{40,}',
  String.raw`hooks\.slack\.com/services/\w+/\w+`,
];
const NAME = 'passw(?:or)?d|pwd|passphrase|secret|token|(?:api|access|private|signing|encryption)[-_ ]?key';

const PATTERNS: Record<string, RegExp> = {
  'a private key': /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/,
  'a token': new RegExp(String.raw`\b(?:${TOKENS.join('|')})`),
  'a web token': /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/,
  // Not `host:8080/path@x`, where the number is a port.
  'a password in an address': /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/@:]{0,200}:(?!\d{1,5}\/)[^\s@]{1,200}@/i,
  'an authorization header': /\b(?:[Bb]earer|[Bb]asic)\s+(?:(?=\S{0,200}\d)(?=\S{0,200}[A-Z])[\w.~+/=-]{16,}|[0-9a-f]{20,})/,
  'a password in a command': /\bcurl\b[^\n]{0,200}\s(?:-u|--user)\s?[^\s:]{1,100}:[^\s:]+/,
  // After `=` any value with a digit. After `:` only one without separators, because "key: rotates-every-90-days" is a sentence.
  'a password or key': new RegExp(
    String.raw`(?:${NAME})["'\x60]?(?:\s{0,3}=\s{0,3}["'\x60]?(?=[^\s"'\x60,;<>\${}()]{0,200}\d)[^\s"'\x60,;<>\${}()]{8,}` +
      String.raw`|\s{0,3}:\s{0,3}["'\x60]?(?=[^\s"'\x60,;<>\${}()_-]{0,200}\d)[^\s"'\x60,;<>\${}()_-]{8,}(?![\w-]))`, 'i'),
  // As in an environment file.
  'a password or key setting': /\b[A-Z][A-Z0-9_]{0,60}(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY)=["']?[^\s"'`,;<>${}()]{8,}/,
};

/** What the first secret found in any text of a value looks like, or nothing. Never the secret itself. */
export function findSecret(value: unknown): string | undefined {
  if (typeof value === 'string') return Object.entries(PATTERNS).find(([, pattern]) => pattern.test(value))?.[0];
  if (typeof value !== 'object' || value === null) return undefined;
  for (const item of Object.values(value)) {
    const found = findSecret(item);
    if (found) return found;
  }
  return undefined;
}
