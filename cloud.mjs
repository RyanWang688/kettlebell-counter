// The Supabase project that stores accounts and training records.
// Both values are public by design: supabase/schema.sql decides who can read
// what. Never put a secret or service_role key here. See supabase/README.md.
// While these are empty, the app works without accounts and hides sign-in.
export const cloud = { url: '', key: '' };
