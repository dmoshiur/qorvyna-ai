import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { adminDb, nowTs } from "@/lib/firebase/admin";

const CONNECTIONS = "activepieces_mcp_connections";
const PENDING = "activepieces_mcp_oauth_states";
const STATE_TTL_MS = 10 * 60_000;
const MAX_TOOL_OUTPUT_CHARS = 24_000;

type OAuthState = {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  discoveryState?: OAuthDiscoveryState;
  authorizationUrl?: string;
};

function encryptionKey(): Buffer {
  const secret = (process.env.PROVIDER_SECRET_KEY || process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (secret.length < 32 || /replace-with|example|changeme/i.test(secret)) throw new Error("MCP_ENCRYPTION_NOT_CONFIGURED");
  return createHash("sha256").update(secret).digest();
}

function encrypt(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url")).join(".");
}

function decrypt<T>(value: string): T {
  const [ivRaw, tagRaw, ciphertextRaw] = value.split(".");
  if (!ivRaw || !tagRaw || !ciphertextRaw) throw new Error("MCP_CREDENTIAL_INVALID");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertextRaw, "base64url")), decipher.final()]).toString("utf8")) as T;
}

export function activepiecesServerUrl(): URL {
  const raw = (process.env.AP_MCP_URL || "").trim();
  if (!raw) throw new Error("ACTIVEPIECES_MCP_NOT_CONFIGURED");
  const url = new URL(raw);
  const production = process.env.NODE_ENV === "production";
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && !production && ["localhost", "127.0.0.1"].includes(url.hostname))) || url.username || url.password || url.search || url.hash) {
    throw new Error("ACTIVEPIECES_MCP_URL_INVALID");
  }
  return url;
}

function callbackUrl(): string {
  const configured = new URL(process.env.NEXT_PUBLIC_APP_URL || "https://qorvyna.online");
  if (process.env.NODE_ENV === "production" && configured.protocol !== "https:") throw new Error("MCP_CALLBACK_HTTPS_REQUIRED");
  return new URL("/api/mcp/activepieces/callback", configured.origin).toString();
}

export function hashOAuthState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

export class ActivepiecesOAuthProvider implements OAuthClientProvider {
  clientInformationValue?: OAuthClientInformationMixed;
  tokensValue?: OAuthTokens;
  codeVerifierValue = "";
  discoveryValue?: OAuthDiscoveryState;
  authorizationUrl?: URL;

  constructor(private readonly stateValue: string, initial: OAuthState = {}) {
    this.clientInformationValue = initial.clientInformation;
    this.tokensValue = initial.tokens;
    this.codeVerifierValue = initial.codeVerifier ?? "";
    this.discoveryValue = initial.discoveryState;
    this.authorizationUrl = initial.authorizationUrl ? new URL(initial.authorizationUrl) : undefined;
  }

  get redirectUrl() { return callbackUrl(); }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "QORVYNA AI",
      client_uri: new URL("/", new URL(process.env.NEXT_PUBLIC_APP_URL || "https://qorvyna.online").origin).toString(),
      redirect_uris: [this.redirectUrl.toString()],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state() { return this.stateValue; }
  clientInformation() { return this.clientInformationValue; }
  saveClientInformation(value: OAuthClientInformationMixed) { this.clientInformationValue = value; }
  tokens() { return this.tokensValue; }
  saveTokens(value: OAuthTokens) { this.tokensValue = value; }
  saveCodeVerifier(value: string) { this.codeVerifierValue = value; }
  codeVerifier() { if (!this.codeVerifierValue) throw new Error("MCP_OAUTH_VERIFIER_MISSING"); return this.codeVerifierValue; }
  saveDiscoveryState(value: OAuthDiscoveryState) { this.discoveryValue = value; }
  discoveryState() { return this.discoveryValue; }
  redirectToAuthorization(value: URL) { this.authorizationUrl = value; }
}

export async function savePendingOAuth(uid: string, state: string, provider: ActivepiecesOAuthProvider) {
  if (!provider.authorizationUrl || !provider.codeVerifierValue || !provider.clientInformationValue) throw new Error("MCP_OAUTH_START_INCOMPLETE");
  const expires = Date.now() + STATE_TTL_MS;
  await adminDb().collection(PENDING).doc(hashOAuthState(state)).create({
    user_id: uid,
    status: "pending",
    expires_at_ms: expires,
    encrypted_state: encrypt({
      clientInformation: provider.clientInformationValue,
      codeVerifier: provider.codeVerifierValue,
      discoveryState: provider.discoveryValue,
      authorizationUrl: provider.authorizationUrl.toString(),
    } satisfies OAuthState),
    expire_at: new Date(expires),
    created_at: nowTs(),
  });
}

export async function consumePendingOAuth(uid: string, state: string): Promise<OAuthState | null> {
  const db = adminDb();
  const ref = db.collection(PENDING).doc(hashOAuthState(state));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!snap.exists || data?.status !== "pending" || data.user_id !== uid || typeof data.expires_at_ms !== "number" || data.expires_at_ms <= Date.now() || typeof data.encrypted_state !== "string") return null;
    tx.update(ref, { status: "used", used_at: nowTs() });
    return decrypt<OAuthState>(data.encrypted_state);
  });
}

export async function saveActivepiecesConnection(uid: string, state: OAuthState) {
  if (!state.tokens?.access_token || !state.clientInformation) throw new Error("MCP_OAUTH_TOKEN_MISSING");
  await adminDb().collection(CONNECTIONS).doc(uid).set({
    user_id: uid,
    status: "connected",
    encrypted_state: encrypt(state),
    connected_at: nowTs(),
    updated_at: nowTs(),
  }, { merge: true });
}

export async function getActivepiecesConnection(uid: string): Promise<{ connected: boolean; state?: OAuthState; connectedAt?: string }> {
  const snap = await adminDb().collection(CONNECTIONS).doc(uid).get();
  const data = snap.data();
  if (!snap.exists || data?.status !== "connected" || typeof data.encrypted_state !== "string") return { connected: false };
  try {
    const state = decrypt<OAuthState>(data.encrypted_state);
    if (!state.tokens?.access_token || !state.clientInformation) return { connected: false };
    const ts = data.connected_at as { toDate?: () => Date } | undefined;
    return { connected: true, state, connectedAt: ts?.toDate?.().toISOString() };
  } catch {
    return { connected: false };
  }
}

export async function disconnectActivepieces(uid: string) {
  await adminDb().collection(CONNECTIONS).doc(uid).delete();
}

async function withClient<T>(uid: string, work: (client: Client) => Promise<T>): Promise<T> {
  const connection = await getActivepiecesConnection(uid);
  if (!connection.connected || !connection.state) throw new Error("ACTIVEPIECES_NOT_CONNECTED");
  const provider = new ActivepiecesOAuthProvider(randomBytes(24).toString("base64url"), connection.state);
  // A discovery-less provider cannot safely authorize an arbitrary destination.
  // activepiecesServerUrl validates the configured HTTPS origin before use.
  const serverUrl = activepiecesServerUrl();
  const client = new Client({ name: "qorvyna-ai", version: "1.0.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(serverUrl, { authProvider: provider });
  try {
    await client.connect(transport);
    const result = await work(client);
    const updatedState: OAuthState = {
      clientInformation: provider.clientInformationValue,
      tokens: provider.tokensValue,
      codeVerifier: provider.codeVerifierValue,
      discoveryState: provider.discoveryValue,
    };
    await saveActivepiecesConnection(uid, updatedState);
    return result;
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

export async function listActivepiecesTools(uid: string) {
  return withClient(uid, async (client) => {
    const result = await client.listTools();
    return result.tools.slice(0, 100).map((tool) => ({
      name: String(tool.name).slice(0, 120),
      description: String(tool.description ?? "").slice(0, 1000),
      inputSchema: tool.inputSchema,
      // MCP marks this as a hint, so callers still re-check it on every use.
      readOnlyHint: tool.annotations?.readOnlyHint === true,
    }));
  });
}

export async function callActivepiecesTool(uid: string, name: string, args: Record<string, unknown>) {
  if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(name)) throw new Error("MCP_TOOL_NAME_INVALID");
  if (Buffer.byteLength(JSON.stringify(args), "utf8") > 32_000) throw new Error("MCP_TOOL_ARGUMENTS_TOO_LARGE");
  return withClient(uid, async (client) => {
    const result = await client.callTool({ name, arguments: args });
    const text = JSON.stringify(result);
    return { result: text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}…[truncated]` : text, isError: result.isError === true };
  });
}
