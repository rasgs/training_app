// Makes the "Secret Key (for OAuth)" that Supabase's Apple provider needs,
// from the .p8 key downloaded from developer.apple.com. Runs locally; nothing
// is sent anywhere. Apple lets the result live at most 6 months: run it again
// before then and paste the new value into Supabase.
//
//   node tools/apple_secret.mjs <AuthKey_XXXX.p8> <TEAM_ID> <KEY_ID> <SERVICES_ID>
//
// Keep the .p8 file out of this repository.
import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';

const [file, teamId, keyId, servicesId] = process.argv.slice(2);
if (!servicesId) {
  console.error('Usage: node tools/apple_secret.mjs <AuthKey_XXXX.p8> <TEAM_ID> <KEY_ID> <SERVICES_ID>');
  process.exit(1);
}
const b64url = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const days = 180;
const head = b64url({ alg: 'ES256', kid: keyId, typ: 'JWT' });
const body = b64url({ iss: teamId, iat: now, exp: now + days * 86400, aud: 'https://appleid.apple.com', sub: servicesId });
const key = createPrivateKey(readFileSync(file));
const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
console.log(`${head}.${body}.${sig}`);
console.error(`\nPaste the line above into Supabase → Authentication → Sign In / Providers → Apple → Secret Key.`);
console.error(`It expires ${new Date((now + days * 86400) * 1000).toDateString()}: run this again before then.`);
