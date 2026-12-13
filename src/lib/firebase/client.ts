// Compatibility facade; authentication is served by the self-hosted Supabase
// Auth/Postgres stack. This module contains no Firebase client initialization.
export {
  fbAuth,
  firebaseBrowserConfigured,
  FIREBASE_NOT_CONFIGURED_MESSAGE,
  waitForAuthUser,
  getFirebaseIdToken,
} from "@/lib/auth/supabase-client";
