export function emailVerificationActionSettings(origin: string) {
  const continueUrl = new URL("/verify", origin);
  continueUrl.searchParams.set("next", "/login?verified=1");
  return { url: continueUrl.toString() };
}
