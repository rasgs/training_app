// Supabase project settings: Dashboard → Project Settings → API.
// The publishable (anon) key is meant to be shipped to browsers; row-level security
// in supabase/schema.sql is what keeps each user's data private.
// Leave both empty to run without accounts (data stays in this browser only).
export const SUPABASE_URL = 'https://xtyrevejuixwglmzylsq.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_pp57-SKSZyjrv3n4JfMSQQ_R4okq03D';

// "Sign in with …" buttons on the login screen, in this order. Each provider
// must be turned on in Supabase → Authentication → Sign In / Providers first.
// Supported here: 'apple', 'google'.
export const SIGN_IN_PROVIDERS = ['apple', 'google'];
