// Message text is screened for the shapes secrets take. A match refuses the message; the bus carries names, never values.
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "a MongoDB connection string", re: /mongodb(\+srv)?:\/\/[^\s]+:[^\s]+@/i },
  { name: "a URL with embedded credentials", re: /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i },
  { name: "an Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "an OpenAI-style key", re: /\bsk-[A-Za-z0-9]{32,}/ },
  { name: "an AWS access key", re: /\b(AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { name: "a Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "a GitHub token", re: /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { name: "a SendGrid key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/ },
  { name: "a Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "a Chorus token", re: /\bch_[A-Za-z0-9_-]{32,}\b/ },
  { name: "a private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "a bearer token", re: /\bbearer\s+[A-Za-z0-9._~+/=-]{24,}/i },
  { name: "a JSON web token", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: "a password assignment", re: /\b(password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*['"]?[^\s'"]{8,}/i },
];

/** The name of the first secret shape found in the text, or null when it is clean. */
export function findSecretShape(text: string): string | null {
  for (const p of PATTERNS) if (p.re.test(text)) return p.name;
  return null;
}
