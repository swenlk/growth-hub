#!/bin/bash
# Creates the Keycloak database and user on the host MySQL server, then exits.
# This container is not a database.
set -euo pipefail

host="${MYSQL_HOST}"
port="${MYSQL_PORT}"
root_user="${MYSQL_ROOT_USER}"
root_password="${MYSQL_ROOT_PASSWORD}"
database="${KC_DB_URL_DATABASE}"
db_user="${KC_DB_USERNAME}"
db_password="${KC_DB_PASSWORD}"

fail() {
  echo "$1" >&2
  exit 1
}

case "$database" in
  "" | *[!A-Za-z0-9_-]*) fail "KC_DB_URL_DATABASE must contain only letters, numbers, underscores, and hyphens." ;;
esac
case "$db_user" in
  "" | *[!A-Za-z0-9_-]*) fail "KC_DB_USERNAME must contain only letters, numbers, underscores, and hyphens." ;;
esac
case "$root_user" in
  "" | *[!A-Za-z0-9_-]*) fail "MYSQL_ROOT_USER must contain only letters, numbers, underscores, and hyphens." ;;
esac
if [ -z "$port" ]; then
  fail "Set MYSQL_PORT in .env before starting Compose."
fi
if [ -z "$db_password" ]; then
  fail "Set KC_DB_PASSWORD in .env before starting Compose."
fi

write_cnf() {
  local file="$1"
  local user="$2"
  local password="$3"
  local escaped="${password//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  umask 077
  cat >"$file" <<EOF
[client]
protocol=tcp
host=${host}
port=${port}
user=${user}
password="${escaped}"
EOF
}

server_is_up() {
  local output
  if output=$(mysqladmin --defaults-extra-file="$1" ping 2>&1); then
    return 0
  fi
  case "$output" in
    *"Access denied"* | *"ERROR 1045"*) return 0 ;;
  esac
  return 1
}

echo "Waiting for MySQL at ${host}:${port}..."
server_up=0
for _ in {1..30}; do
  if [ -n "$root_password" ]; then
    write_cnf /tmp/mysql-root.cnf "$root_user" "$root_password"
    if server_is_up /tmp/mysql-root.cnf; then
      server_up=1
      break
    fi
  fi
  write_cnf /tmp/mysql-app.cnf "$db_user" "$db_password"
  if server_is_up /tmp/mysql-app.cnf; then
    server_up=1
    break
  fi
  sleep 2
done

if [ "$server_up" -ne 1 ]; then
  fail "MySQL at ${host}:${port} did not accept a connection. Check that MySQL is running, bind-address allows Docker, and the passwords in .env are correct."
fi

write_cnf /tmp/mysql-app.cnf "$db_user" "$db_password"
if mysql --defaults-extra-file=/tmp/mysql-app.cnf -e "SELECT 1" "$database" >/dev/null 2>&1; then
  echo "MySQL database ${database} is already reachable as ${db_user}."
  exit 0
fi

if [ -z "$root_password" ]; then
  fail "The Keycloak database is not ready. Set MYSQL_ROOT_PASSWORD in .env so Compose can create ${database} and the ${db_user} user."
fi

sql_escape() {
  printf "%s" "$1" | sed "s/\\\\/\\\\\\\\/g; s/'/''/g"
}

escaped_password="$(sql_escape "$db_password")"
write_cnf /tmp/mysql-root.cnf "$root_user" "$root_password"

{
  printf 'CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n' "$database"
  printf "CREATE USER IF NOT EXISTS '%s'@'%%' IDENTIFIED BY '%s';\n" "$db_user" "$escaped_password"
  printf "ALTER USER '%s'@'%%' IDENTIFIED BY '%s';\n" "$db_user" "$escaped_password"
  printf "GRANT ALL PRIVILEGES ON \`%s\`.* TO '%s'@'%%';\n" "$database" "$db_user"
  printf 'FLUSH PRIVILEGES;\n'
} >/tmp/mysql-init.sql

mysql --defaults-extra-file=/tmp/mysql-root.cnf </tmp/mysql-init.sql

mysql --defaults-extra-file=/tmp/mysql-app.cnf -e "SELECT 1" "$database" >/dev/null
echo "MySQL database ${database} is ready for ${db_user}."
