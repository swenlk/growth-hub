# Growth Hub

Multi-tenant staff training. Next.js serves the UI and API. MongoDB stores tenants, courses, staff, and assignments. Keycloak handles login.

MySQL and MongoDB stay on the host. Docker runs Keycloak and the app. Commands are from the project root. Compose reads `.env`.

Prerequisites: Docker, MySQL 8 on port 3306, MongoDB on port 27017. MySQL must accept connections from Docker. In `my.ini`, set `bind-address = 0.0.0.0` and restart MySQL.

## Deployment

### 1. Environment

```powershell
Copy-Item .env.example .env
```

Set these in `.env`:

- `AUTH_URL` — public app origin, for example `https://app.example.com`
- `KC_HOSTNAME` and `KEYCLOAK_ISSUER` — public Keycloak origin. The issuer ends with `/realms/growth-hub`
- `KEYCLOAK_ADMIN_PASSWORD` — initial Keycloak administrator password
- `KC_DB_PASSWORD` — password for the Keycloak MySQL user
- `MYSQL_ROOT_PASSWORD` — host MySQL administrator password, used to create that database and user

Leave `AUTH_SECRET`, `KEYCLOAK_CLIENT_SECRET`, and `KEYCLOAK_ADMIN_CLIENT_SECRET` empty. The first start fills them in.

Optional Microsoft sign-in: set `MICROSOFT_ENTRA_TENANT_ID`, `MICROSOFT_ENTRA_CLIENT_ID`, and `MICROSOFT_ENTRA_CLIENT_SECRET`.

### 2. Start

```powershell
docker compose up -d --build
```

The first start builds the Keycloak provider, creates the MySQL database and user, starts Keycloak, configures the realm, then starts the app. The first Keycloak boot can take a few minutes.

### 3. Check

```powershell
docker compose ps
docker compose logs web
```

- App: the `AUTH_URL` you set
- Health: `<AUTH_URL>/api/health`
- Keycloak admin: `<KC_HOSTNAME>/admin` with `KEYCLOAK_ADMIN` / `KEYCLOAK_ADMIN_PASSWORD`

If Microsoft sign-in is enabled, register the Entra redirect URI printed in the web logs.

Create the first user in realm `growth-hub` with realm role `super_admin`, then sign in.

## Later changes

Edit `.env` and run:

```powershell
docker compose up -d
```

Compose recreates each service whose settings changed. Every app start applies the realm again:

- Redirect URIs, web origins, and post-logout URIs follow `AUTH_URL`
- Keycloak requires HTTPS when `KC_HOSTNAME` uses `https://`
- Microsoft sign-in follows the Entra variables. Clearing all three disables the button
- A new `KC_DB_PASSWORD` is applied when `MYSQL_ROOT_PASSWORD` is set

`KEYCLOAK_ADMIN_PASSWORD` is applied only on the first Keycloak boot. To replace `AUTH_SECRET`, set the new value; clearing it keeps the current one.

Rebuild after application code or Keycloak provider changes:

```powershell
docker compose up -d --build
```

```powershell
docker compose down
docker compose logs -f web
docker compose logs -f keycloak
```

`docker compose down` does not delete MySQL, MongoDB, `./media`, or the generated secrets.

## App on the host

Keycloak still runs in Docker:

```powershell
npm install
docker compose up -d mysql-init keycloak
npm run setup:keycloak
npm run dev
```

Keep `KEYCLOAK_INTERNAL_URL=http://localhost:8090`. Compose sets `http://keycloak:8090` for the web container.

## Production

- Use real passwords for MySQL and `KEYCLOAK_ADMIN_PASSWORD`.
- Set `AUTH_URL=https://<app-host>`, `KC_HOSTNAME=https://<auth-host>`, and `KEYCLOAK_ISSUER=https://<auth-host>/realms/growth-hub`.
- Put TLS in front of ports 3002 and 8090. Keycloak trusts `X-Forwarded-*` headers.
- After the auth host changes, register the new Entra redirect URI from `docker compose logs web`.
- Back up MySQL database `growth-hub`, MongoDB database `growth_hub`, and `./media`.
