#!/bin/sh
set -eu

echo "Configuring the Keycloak realm..."
node /opt/keycloak-setup/setup-keycloak.mjs

bootstrap=/bootstrap/keycloak.env
if [ -f "$bootstrap" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line=$(printf '%s' "$line" | tr -d '\r')
    hash="#"
    case "$line" in
      "" | "$hash"*) continue ;;
    esac
    key=${line%%=*}
    value=${line#*=}
    case "$value" in
      \"*\")
        value=${value#\"}
        value=${value%\"}
        ;;
      \'*\')
        value=${value#\'}
        value=${value%\'}
        ;;
    esac
    case "$key" in
      AUTH_SECRET | KEYCLOAK_ISSUER | KEYCLOAK_CLIENT_ID | KEYCLOAK_CLIENT_SECRET | KEYCLOAK_ADMIN_CLIENT_ID | KEYCLOAK_ADMIN_CLIENT_SECRET) ;;
      *) continue ;;
    esac
    eval "current=\${$key-}"
    if [ -z "$current" ]; then
      export "$key=$value"
    fi
  done <"$bootstrap"
fi

unset KEYCLOAK_ADMIN KEYCLOAK_ADMIN_PASSWORD \
  MICROSOFT_ENTRA_TENANT_ID MICROSOFT_ENTRA_CLIENT_ID MICROSOFT_ENTRA_CLIENT_SECRET \
  KEYCLOAK_SETUP_QUIET BOOTSTRAP_ENV_FILE ENV_FILE KC_HOSTNAME || true

mkdir -p /app/media
chown -R nextjs:nodejs /app/media
exec su-exec nextjs:nodejs "$@"
