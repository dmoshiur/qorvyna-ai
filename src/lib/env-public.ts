// Browser-safe public configuration for the self-hosted Supabase backend.
export const supabasePublic = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
};
export const firebasePublic = { apiKey: "", authDomain: "", projectId: "", messagingSenderId: "", appId: "" };
export const firebaseProjectId = "";
export const firebaseAuthDomain = "";
export const firebaseAuthUsesSameOriginHandler = false;
export const firebaseConfigWarnings: string[] = [];
export function isConfigured() { return Boolean(supabasePublic.url && supabasePublic.anonKey); }
