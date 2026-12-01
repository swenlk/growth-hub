/**
 * Idempotent Keycloak bootstrap for the single `growth-hub` realm.
 *
 * Host: npm run setup:keycloak
 * Compose: the web container runs this on every start. Redirect URIs follow
 * AUTH_URL. HTTPS is required when KC_HOSTNAME is https. Generated secrets are
 * written back to .env and, in Compose, to the bootstrap file the app reads.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

const REALM = "growth-hub";
const WEB_CLIENT_ID = "growth-hub-web";
const ADMIN_CLIENT_ID = "growth-hub-admin";
const REALM_ROLES = ["super_admin", "tenant_admin", "staff"] as const;
const SERVICE_ACCOUNT_ROLES = ["manage-users", "view-users", "query-users", "view-realm"] as const;

const envSchema = z.object({
  baseUrl: z.string().url(),
  adminUsername: z.string().min(1),
  adminPassword: z.string().min(1),
});

type KcClient = {
  id?: string;
  clientId?: string;
  name?: string;
  enabled?: boolean;
  protocol?: string;
  publicClient?: boolean;
  clientAuthenticatorType?: string;
  standardFlowEnabled?: boolean;
  implicitFlowEnabled?: boolean;
  directAccessGrantsEnabled?: boolean;
  serviceAccountsEnabled?: boolean;
  redirectUris?: string[];
  webOrigins?: string[];
  attributes?: Record<string, string>;
};

type ProtocolMapper = {
  id?: string;
  name: string;
  protocol: string;
  protocolMapper: string;
  config: Record<string, string>;
};

type RoleRep = {
  id: string;
  name: string;
};

function parseEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }

  return values;
}

function readEnvMap(filePath: string): Map<string, string> {
  if (!existsSync(filePath)) return new Map();
  return parseEnv(readFileSync(filePath, "utf8"));
}

function loadEnvFiles() {
  const merged = new Map<string, string>();

  for (const filename of [".env", ".env.local"]) {
    for (const [key, value] of readEnvMap(resolve(process.cwd(), filename))) {
      merged.set(key, value);
    }
  }

  for (const [key, value] of merged) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function stripSlash(value: string): string {
  return value.replace(/\/$/, "");
}

function absoluteUrl(value: string, name: string): URL {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("unsupported protocol");
    }
    return url;
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL`);
  }
}

function adminBaseUrl(): string {
  const internal = process.env.KEYCLOAK_URL?.trim() || process.env.KEYCLOAK_INTERNAL_URL?.trim();
  if (internal) return stripSlash(internal);

  const issuer = process.env.KEYCLOAK_ISSUER?.trim();
  if (issuer) return absoluteUrl(issuer, "KEYCLOAK_ISSUER").origin;

  const hostname = process.env.KC_HOSTNAME?.trim();
  if (hostname) return stripSlash(hostname);

  return "http://localhost:8090";
}

function publicOrigin(): string {
  const hostname = process.env.KC_HOSTNAME?.trim();
  if (hostname) return absoluteUrl(hostname, "KC_HOSTNAME").origin;

  const issuer = process.env.KEYCLOAK_ISSUER?.trim();
  if (issuer) return absoluteUrl(issuer, "KEYCLOAK_ISSUER").origin;

  return adminBaseUrl();
}

function publicIssuer(): string {
  const configured = process.env.KEYCLOAK_ISSUER?.trim();
  if (configured) return stripSlash(configured);
  return `${publicOrigin()}/realms/${REALM}`;
}

function appOrigin(): string {
  const raw = process.env.AUTH_URL?.trim() || "http://localhost:3002";
  return absoluteUrl(raw, "AUTH_URL").origin;
}

function realmSsl(): "NONE" | "EXTERNAL" {
  return absoluteUrl(publicOrigin(), "KC_HOSTNAME").protocol === "https:" ? "EXTERNAL" : "NONE";
}

function resolveAuthSecret(): string {
  const current = process.env.AUTH_SECRET?.trim() ?? "";
  if (current) return current;

  const files = [
    process.env.BOOTSTRAP_ENV_FILE?.trim() ?? "",
    process.env.ENV_FILE?.trim() ?? "",
    resolve(process.cwd(), ".env"),
    resolve(process.cwd(), ".env.local"),
  ].filter((file) => file.length > 0);

  for (const file of files) {
    const saved = readEnvMap(file).get("AUTH_SECRET")?.trim() ?? "";
    if (saved) return saved;
  }

  return randomBytes(32).toString("base64url");
}

function formatEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function upsertEnvFile(filePath: string, updates: Record<string, string>) {
  const original = readFileSync(filePath, "utf8");
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const lines = original.split(/\r?\n/);
  const seen = new Set<string>();

  const next = lines.map((line) => {
    const match = line.match(/^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*)=(.*)$/);
    if (!match) return line;
    const key = match[2];
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line;
    seen.add(key);
    return `${match[1]}${key}${match[3]}=${formatEnvValue(updates[key] ?? "")}`;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (seen.has(key)) continue;
    if (next.length > 0 && next[next.length - 1] !== "") next.push("");
    next.push(`${key}=${formatEnvValue(value)}`);
  }

  const text = next.join(newline);
  writeFileSync(filePath, text.endsWith("\n") ? text : `${text}${newline}`);
}

function envFilesToUpdate(): string[] {
  const explicit = process.env.ENV_FILE?.trim();
  if (explicit) return existsSync(explicit) ? [explicit] : [];

  return [".env", ".env.local"]
    .map((filename) => resolve(process.cwd(), filename))
    .filter((file) => existsSync(file));
}

function persistGenerated(updates: Record<string, string>): string[] {
  const written: string[] = [];
  const bootstrap = process.env.BOOTSTRAP_ENV_FILE?.trim();

  if (bootstrap) {
    const lines = Object.entries(updates).map(([key, value]) => `${key}=${value}`);
    writeFileSync(bootstrap, `${lines.join("\n")}\n`);
    written.push(bootstrap);
  }

  for (const file of envFilesToUpdate()) {
    try {
      upsertEnvFile(file, updates);
      written.push(file);
    } catch (error) {
      const message = error instanceof Error ? error.message : "could not write the file";
      if (!bootstrap) throw new Error(`Could not update ${file}: ${message}`);
      console.error(`Could not update ${file}: ${message}`);
    }
  }

  return written;
}

async function waitForKeycloak(baseUrl: string) {
  let lastError = "no response";

  for (let attempt = 1; attempt <= 60; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/realms/master`);
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "connection failed";
    }

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5000));
  }

  throw new Error(`Keycloak is not reachable at ${baseUrl} (${lastError})`);
}

async function adminToken(baseUrl: string, username: string, password: string) {
  const body = new URLSearchParams({
    grant_type: "password",
    client_id: "admin-cli",
    username,
    password,
  });

  const response = await fetch(`${baseUrl}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new Error("Keycloak rejected the admin username or password");
  }

  const json = (await response.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error("Keycloak admin token response had no access_token");
  }

  return json.access_token;
}

function api(baseUrl: string, token: string) {
  return async function request(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
}

async function readError(response: Response) {
  const text = (await response.text()).trim();
  return text.slice(0, 400) || response.statusText;
}

async function ensureRealm(request: ReturnType<typeof api>) {
  const existing = await request("GET", `/admin/realms/${REALM}`);

  if (existing.status === 404) {
    const created = await request("POST", "/admin/realms", {
      realm: REALM,
      enabled: true,
    });
    if (!created.ok) {
      throw new Error(`Could not create realm ${REALM}: ${await readError(created)}`);
    }
  } else if (!existing.ok) {
    throw new Error(`Could not read realm ${REALM}: ${await readError(existing)}`);
  }

  const currentResponse = await request("GET", `/admin/realms/${REALM}`);
  if (!currentResponse.ok) {
    throw new Error(`Could not read realm ${REALM}: ${await readError(currentResponse)}`);
  }

  const realm = (await currentResponse.json()) as Record<string, unknown>;
  realm.loginWithEmailAllowed = true;
  realm.editUsernameAllowed = false;
  realm.bruteForceProtected = true;
  // Dev only. The web container is not localhost from Keycloak's point of view.
  realm.sslRequired = realmSsl();
  realm.loginTheme = "growth-hub";

  const updated = await request("PUT", `/admin/realms/${REALM}`, realm);
  if (!updated.ok) {
    throw new Error(`Could not update realm ${REALM}: ${await readError(updated)}`);
  }
}

async function ensureRealmRoles(request: ReturnType<typeof api>) {
  for (const role of REALM_ROLES) {
    const existing = await request("GET", `/admin/realms/${REALM}/roles/${role}`);
    if (existing.ok) continue;
    if (existing.status !== 404) {
      throw new Error(`Could not read role ${role}: ${await readError(existing)}`);
    }

    const created = await request("POST", `/admin/realms/${REALM}/roles`, {
      name: role,
      description: `Training platform role ${role}`,
    });
    if (!created.ok) {
      throw new Error(`Could not create role ${role}: ${await readError(created)}`);
    }
  }
}

async function findClient(request: ReturnType<typeof api>, clientId: string) {
  const response = await request("GET", `/admin/realms/${REALM}/clients?clientId=${encodeURIComponent(clientId)}`);
  if (!response.ok) {
    throw new Error(`Could not list client ${clientId}: ${await readError(response)}`);
  }

  const clients = (await response.json()) as KcClient[];
  return clients.find((client) => client.clientId === clientId);
}

async function ensureClient(request: ReturnType<typeof api>, desired: KcClient) {
  const existing = await findClient(request, desired.clientId ?? "");

  if (!existing) {
    const created = await request("POST", `/admin/realms/${REALM}/clients`, desired);
    if (!created.ok) {
      throw new Error(`Could not create client ${desired.clientId}: ${await readError(created)}`);
    }
  } else if (existing.id) {
    const updated = await request("PUT", `/admin/realms/${REALM}/clients/${existing.id}`, {
      ...existing,
      ...desired,
      id: existing.id,
      attributes: { ...existing.attributes, ...desired.attributes },
    });
    if (!updated.ok) {
      throw new Error(`Could not update client ${desired.clientId}: ${await readError(updated)}`);
    }
  }

  const client = await findClient(request, desired.clientId ?? "");
  if (!client?.id) {
    throw new Error(`Client ${desired.clientId} has no id after save`);
  }
  return client.id;
}

async function ensureMapper(request: ReturnType<typeof api>, clientUuid: string, mapper: ProtocolMapper) {
  const response = await request("GET", `/admin/realms/${REALM}/clients/${clientUuid}/protocol-mappers/models`);
  if (!response.ok) {
    throw new Error(`Could not list mappers: ${await readError(response)}`);
  }

  const mappers = (await response.json()) as ProtocolMapper[];
  const existing = mappers.find((item) => item.name === mapper.name);

  if (!existing) {
    const created = await request(
      "POST",
      `/admin/realms/${REALM}/clients/${clientUuid}/protocol-mappers/models`,
      mapper,
    );
    if (!created.ok) {
      throw new Error(`Could not create mapper ${mapper.name}: ${await readError(created)}`);
    }
    return;
  }

  const updated = await request(
    "PUT",
    `/admin/realms/${REALM}/clients/${clientUuid}/protocol-mappers/models/${existing.id}`,
    { ...existing, ...mapper, id: existing.id },
  );
  if (!updated.ok) {
    throw new Error(`Could not update mapper ${mapper.name}: ${await readError(updated)}`);
  }
}

async function ensureTenantAttribute(request: ReturnType<typeof api>) {
  const response = await request("GET", `/admin/realms/${REALM}/users/profile`);
  if (!response.ok) {
    throw new Error(`Could not read user profile: ${await readError(response)}`);
  }

  const profile = (await response.json()) as {
    attributes?: Array<Record<string, unknown>>;
    unmanagedAttributePolicy?: string;
  };

  const attributes = profile.attributes ?? [];
  if (!attributes.some((attribute) => attribute.name === "tenantId")) {
    attributes.push({
      name: "tenantId",
      displayName: "Tenant ID",
      permissions: { view: ["admin"], edit: ["admin"] },
      multivalued: false,
    });
  }

  // The app stores one display name. A required last name blocks first login.
  for (const attribute of attributes) {
    if (attribute.name === "lastName") {
      delete attribute.required;
    }
  }

  const updated = await request("PUT", `/admin/realms/${REALM}/users/profile`, {
    ...profile,
    attributes,
    unmanagedAttributePolicy: profile.unmanagedAttributePolicy ?? "ADMIN_EDIT",
  });
  if (!updated.ok) {
    throw new Error(`Could not update user profile: ${await readError(updated)}`);
  }
}

async function ensureAdminApiScope(request: ReturnType<typeof api>, clientUuid: string) {
  // Keycloak 26.8 rejects Admin API calls unless the token includes this scope.
  const scopesResponse = await request("GET", `/admin/realms/${REALM}/client-scopes`);
  if (!scopesResponse.ok) {
    throw new Error(`Could not list client scopes: ${await readError(scopesResponse)}`);
  }
  const scopes = (await scopesResponse.json()) as Array<{ id: string; name: string }>;
  const adminScope = scopes.find((scope) => scope.name === "kc-admin-api");
  if (!adminScope) {
    throw new Error("Keycloak client scope kc-admin-api is missing");
  }

  const assignedResponse = await request(
    "GET",
    `/admin/realms/${REALM}/clients/${clientUuid}/default-client-scopes`,
  );
  if (!assignedResponse.ok) {
    throw new Error(`Could not list default client scopes: ${await readError(assignedResponse)}`);
  }
  const assigned = (await assignedResponse.json()) as Array<{ id: string }>;
  if (assigned.some((scope) => scope.id === adminScope.id)) return;

  const added = await request(
    "PUT",
    `/admin/realms/${REALM}/clients/${clientUuid}/default-client-scopes/${adminScope.id}`,
  );
  if (!added.ok) {
    throw new Error(`Could not assign kc-admin-api scope: ${await readError(added)}`);
  }
}

async function ensureServiceAccountRoles(request: ReturnType<typeof api>, clientUuid: string) {
  const userResponse = await request("GET", `/admin/realms/${REALM}/clients/${clientUuid}/service-account-user`);
  if (!userResponse.ok) {
    throw new Error(`Could not read service account: ${await readError(userResponse)}`);
  }
  const user = (await userResponse.json()) as { id: string };

  const realmManagement = await findClient(request, "realm-management");
  if (!realmManagement?.id) {
    throw new Error("realm-management client is missing");
  }

  const roles: RoleRep[] = [];
  for (const roleName of SERVICE_ACCOUNT_ROLES) {
    const roleResponse = await request(
      "GET",
      `/admin/realms/${REALM}/clients/${realmManagement.id}/roles/${roleName}`,
    );
    if (!roleResponse.ok) {
      throw new Error(`Could not read realm-management role ${roleName}: ${await readError(roleResponse)}`);
    }
    roles.push((await roleResponse.json()) as RoleRep);
  }

  const assigned = await request(
    "POST",
    `/admin/realms/${REALM}/users/${user.id}/role-mappings/clients/${realmManagement.id}`,
    roles,
  );
  if (!assigned.ok && assigned.status !== 409) {
    throw new Error(`Could not grant service account roles: ${await readError(assigned)}`);
  }
}

async function clientSecret(request: ReturnType<typeof api>, clientUuid: string) {
  const response = await request("GET", `/admin/realms/${REALM}/clients/${clientUuid}/client-secret`);
  if (!response.ok) {
    throw new Error(`Could not read client secret: ${await readError(response)}`);
  }
  const secret = (await response.json()) as { value?: string };
  if (!secret.value) {
    throw new Error("Client secret was empty");
  }
  return secret.value;
}

const MICROSOFT_ALIAS = "microsoft";
const MICROSOFT_FLOW = "growth-hub-microsoft";
const MICROSOFT_POST_FLOW = "growth-hub-microsoft-post";
const SKIP_UPDATE_PASSWORD = "growth-hub-microsoft-no-password";

function microsoftSettings() {
  const tenantId = process.env.MICROSOFT_ENTRA_TENANT_ID?.trim() ?? "";
  const clientId = process.env.MICROSOFT_ENTRA_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.MICROSOFT_ENTRA_CLIENT_SECRET?.trim() ?? "";
  const present = [tenantId, clientId, clientSecret].filter((value) => value.length > 0).length;
  if (present === 0) return null;
  if (present < 3) {
    throw new Error(
      "Microsoft sign-in needs MICROSOFT_ENTRA_TENANT_ID, MICROSOFT_ENTRA_CLIENT_ID, and MICROSOFT_ENTRA_CLIENT_SECRET",
    );
  }
  return { tenantId, clientId, clientSecret };
}

async function ensureMicrosoftBrokerFlow(request: ReturnType<typeof api>) {
  const listed = await request("GET", `/admin/realms/${REALM}/authentication/flows`);
  if (!listed.ok) {
    throw new Error(`Could not list authentication flows: ${await readError(listed)}`);
  }
  const flows = (await listed.json()) as { alias?: string }[];
  if (!flows.some((flow) => flow.alias === MICROSOFT_FLOW)) {
    const created = await request("POST", `/admin/realms/${REALM}/authentication/flows`, {
      alias: MICROSOFT_FLOW,
      description: "Link a Microsoft account to the Growth Hub user with the same email",
      providerId: "basic-flow",
      topLevel: true,
      builtIn: false,
    });
    if (!created.ok) {
      throw new Error(`Could not create the Microsoft sign-in flow: ${await readError(created)}`);
    }
  }

  for (const provider of ["idp-detect-existing-broker-user", "idp-auto-link", SKIP_UPDATE_PASSWORD]) {
    await ensureFlowExecution(request, MICROSOFT_FLOW, provider);
  }
}

async function ensureMicrosoftPostFlow(request: ReturnType<typeof api>) {
  const listed = await request("GET", `/admin/realms/${REALM}/authentication/flows`);
  if (!listed.ok) {
    throw new Error(`Could not list authentication flows: ${await readError(listed)}`);
  }
  const flows = (await listed.json()) as { alias?: string }[];
  if (!flows.some((flow) => flow.alias === MICROSOFT_POST_FLOW)) {
    const created = await request("POST", `/admin/realms/${REALM}/authentication/flows`, {
      alias: MICROSOFT_POST_FLOW,
      description: "Microsoft sign-in keeps the Microsoft account as the only credential",
      providerId: "basic-flow",
      topLevel: true,
      builtIn: false,
    });
    if (!created.ok) {
      throw new Error(`Could not create the Microsoft post-login flow: ${await readError(created)}`);
    }
  }

  await ensureFlowExecution(request, MICROSOFT_POST_FLOW, SKIP_UPDATE_PASSWORD);
}

async function ensureFlowExecution(request: ReturnType<typeof api>, flow: string, provider: string) {
  const path = `/admin/realms/${REALM}/authentication/flows/${encodeURIComponent(flow)}/executions`;
  const listed = await request("GET", path);
  if (!listed.ok) {
    throw new Error(`Could not list the Microsoft sign-in flow: ${await readError(listed)}`);
  }
  let executions = (await listed.json()) as { id?: string; providerId?: string; requirement?: string }[];
  let execution = executions.find((item) => item.providerId === provider);
  if (!execution) {
    const added = await request("POST", `${path}/execution`, { provider });
    if (!added.ok) {
      throw new Error(`Could not add ${provider}: ${await readError(added)}`);
    }
    const again = await request("GET", path);
    if (!again.ok) {
      throw new Error(`Could not list the Microsoft sign-in flow: ${await readError(again)}`);
    }
    executions = (await again.json()) as { id?: string; providerId?: string; requirement?: string }[];
    execution = executions.find((item) => item.providerId === provider);
  }
  if (!execution?.id) {
    throw new Error(`Could not add ${provider} to ${flow}`);
  }
  if (execution.requirement === "REQUIRED") return;

  const updated = await request("PUT", path, { ...execution, requirement: "REQUIRED" });
  if (!updated.ok) {
    throw new Error(`Could not require ${provider}: ${await readError(updated)}`);
  }
}

/** Keep Microsoft sign-in aligned with the Entra ID values. Email and password sign-in is unchanged. */
async function ensureMicrosoftLogin(request: ReturnType<typeof api>) {
  const settings = microsoftSettings();
  const existing = await request("GET", `/admin/realms/${REALM}/identity-provider/instances/${MICROSOFT_ALIAS}`);

  if (!settings) {
    if (existing.status === 404) return false;
    if (!existing.ok) {
      throw new Error(`Could not read Microsoft sign-in: ${await readError(existing)}`);
    }

    const current = (await existing.json()) as { enabled?: boolean };
    if (current.enabled === false) return false;

    const disabled = await request("PUT", `/admin/realms/${REALM}/identity-provider/instances/${MICROSOFT_ALIAS}`, {
      ...current,
      enabled: false,
    });
    if (!disabled.ok) {
      throw new Error(`Could not disable Microsoft sign-in: ${await readError(disabled)}`);
    }
    return false;
  }

  await ensureMicrosoftBrokerFlow(request);
  await ensureMicrosoftPostFlow(request);

  const desired = {
    alias: MICROSOFT_ALIAS,
    displayName: "Sign in with Microsoft",
    providerId: "microsoft",
    enabled: true,
    trustEmail: true,
    storeToken: false,
    linkOnly: false,
    firstBrokerLoginFlowAlias: MICROSOFT_FLOW,
    postBrokerLoginFlowAlias: MICROSOFT_POST_FLOW,
    config: {
      clientId: settings.clientId,
      clientSecret: settings.clientSecret,
      tenantId: settings.tenantId,
      defaultScope: "openid profile email",
      syncMode: "IMPORT",
      guiOrder: "1",
    },
  };

  if (existing.status === 404) {
    const created = await request("POST", `/admin/realms/${REALM}/identity-provider/instances`, desired);
    if (!created.ok) {
      throw new Error(`Could not add Microsoft sign-in: ${await readError(created)}`);
    }
    return true;
  }
  if (!existing.ok) {
    throw new Error(`Could not read Microsoft sign-in: ${await readError(existing)}`);
  }

  const current = (await existing.json()) as { config?: Record<string, string> };
  const updated = await request("PUT", `/admin/realms/${REALM}/identity-provider/instances/${MICROSOFT_ALIAS}`, {
    ...current,
    ...desired,
    config: { ...(current.config ?? {}), ...desired.config },
  });
  if (!updated.ok) {
    throw new Error(`Could not update Microsoft sign-in: ${await readError(updated)}`);
  }
  return true;
}

async function main() {
  loadEnvFiles();

  if (!process.env.KEYCLOAK_ADMIN_PASSWORD?.trim()) {
    throw new Error("Set KEYCLOAK_ADMIN_PASSWORD in .env");
  }

  const env = envSchema.parse({
    baseUrl: adminBaseUrl(),
    adminUsername: process.env.KEYCLOAK_ADMIN ?? process.env.KEYCLOAK_ADMIN_USERNAME,
    adminPassword: process.env.KEYCLOAK_ADMIN_PASSWORD,
  });

  await waitForKeycloak(env.baseUrl);
  const token = await adminToken(env.baseUrl, env.adminUsername, env.adminPassword);
  const request = api(env.baseUrl, token);

  await ensureRealm(request);
  await ensureRealmRoles(request);
  await ensureTenantAttribute(request);

  const origin = appOrigin();
  const webClientId = await ensureClient(request, {
    clientId: WEB_CLIENT_ID,
    name: "Growth Hub web",
    enabled: true,
    protocol: "openid-connect",
    publicClient: false,
    clientAuthenticatorType: "client-secret",
    standardFlowEnabled: true,
    implicitFlowEnabled: false,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false,
    redirectUris: [`${origin}/*`],
    webOrigins: [origin],
    attributes: {
      "pkce.code.challenge.method": "S256",
      "post.logout.redirect.uris": `${origin}/*`,
    },
  });

  const adminClientId = await ensureClient(request, {
    clientId: ADMIN_CLIENT_ID,
    name: "Growth Hub admin",
    enabled: true,
    protocol: "openid-connect",
    publicClient: false,
    clientAuthenticatorType: "client-secret",
    standardFlowEnabled: false,
    implicitFlowEnabled: false,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: true,
  });

  await ensureMapper(request, webClientId, {
    name: "tenantId",
    protocol: "openid-connect",
    protocolMapper: "oidc-usermodel-attribute-mapper",
    config: {
      "user.attribute": "tenantId",
      "claim.name": "tenantId",
      "jsonType.label": "String",
      "id.token.claim": "true",
      "access.token.claim": "true",
      "userinfo.token.claim": "true",
    },
  });

  await ensureMapper(request, webClientId, {
    name: "roles",
    protocol: "openid-connect",
    protocolMapper: "oidc-usermodel-realm-role-mapper",
    config: {
      "claim.name": "roles",
      "jsonType.label": "String",
      multivalued: "true",
      "id.token.claim": "true",
      "access.token.claim": "true",
      "userinfo.token.claim": "true",
    },
  });

  await ensureServiceAccountRoles(request, adminClientId);
  await ensureAdminApiScope(request, adminClientId);
  const microsoft = await ensureMicrosoftLogin(request);

  const webSecret = await clientSecret(request, webClientId);
  const adminSecret = await clientSecret(request, adminClientId);
  const issuer = publicIssuer();
  const entraRedirect = `${publicOrigin()}/realms/${REALM}/broker/microsoft/endpoint`;
  const written = persistGenerated({
    AUTH_SECRET: resolveAuthSecret(),
    KEYCLOAK_ISSUER: issuer,
    KEYCLOAK_CLIENT_ID: WEB_CLIENT_ID,
    KEYCLOAK_CLIENT_SECRET: webSecret,
    KEYCLOAK_ADMIN_CLIENT_ID: ADMIN_CLIENT_ID,
    KEYCLOAK_ADMIN_CLIENT_SECRET: adminSecret,
  });

  const quiet = process.env.KEYCLOAK_SETUP_QUIET === "1";
  if (quiet) {
    console.log(`Keycloak realm ${REALM} is configured for ${origin}.`);
    if (microsoft) {
      console.log(`Microsoft sign-in is enabled. Entra redirect URI: ${entraRedirect}`);
    } else {
      console.log("Microsoft sign-in is off.");
    }
    if (written.length > 0) {
      console.log(`Saved Keycloak settings to ${written.join(", ")}.`);
    }
    return;
  }

  console.log("");
  console.log(`Realm \`${REALM}\` is ready.`);
  if (written.length > 0) {
    console.log(`Updated ${written.join(", ")}.`);
    console.log("");
  }
  console.log(`KEYCLOAK_ISSUER=${issuer}`);
  console.log(`KEYCLOAK_CLIENT_ID=${WEB_CLIENT_ID}`);
  console.log(`KEYCLOAK_CLIENT_SECRET=${webSecret}`);
  console.log(`KEYCLOAK_ADMIN_CLIENT_ID=${ADMIN_CLIENT_ID}`);
  console.log(`KEYCLOAK_ADMIN_CLIENT_SECRET=${adminSecret}`);
  console.log("");
  console.log("On the host, KEYCLOAK_INTERNAL_URL=http://localhost:8090");
  console.log("Inside Compose, the web service sets KEYCLOAK_INTERNAL_URL=http://keycloak:8090");
  console.log(`Redirect origin: ${origin}`);
  if (microsoft) {
    console.log("");
    console.log(`Microsoft sign-in is enabled. Entra redirect URI: ${entraRedirect}`);
  } else {
    console.log("");
    console.log(
      "Microsoft sign-in is off until MICROSOFT_ENTRA_TENANT_ID, MICROSOFT_ENTRA_CLIENT_ID, and MICROSOFT_ENTRA_CLIENT_SECRET are set.",
    );
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    if (import.meta.url === pathToFileURL(entry).href) return true;
  } catch {
    // argv can be a loader path that is not a file URL.
  }
  const normalized = entry.replace(/\\/g, "/");
  return normalized.endsWith("/setup-keycloak.ts") || normalized.endsWith("/setup-keycloak.mjs");
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Keycloak setup failed";
    console.error(message);
    process.exit(1);
  });
}
