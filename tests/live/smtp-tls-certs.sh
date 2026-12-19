#!/bin/bash
# Генерирует тестовые сертификаты для живой проверки SMTP TLS (стенд/тесты).
# Результат в deployment/certs/ (каталог в .gitignore, в репозиторий не коммитится).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT="$ROOT/deployment/certs"
mkdir -p "$OUT"
cd "$OUT"

# 1. Тестовый CA
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 365 \
  -subj "/CN=HMF Test CA" -addext "basicConstraints=critical,CA:TRUE" >/dev/null 2>&1

# 2. Серверный сертификат для smtp-tls (доверенный backend через NODE_EXTRA_CA_CERTS)
cat > ext.cnf <<'EOF'
subjectAltName=DNS:smtp-tls,DNS:localhost,IP:127.0.0.1
EOF
openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=smtp-tls" >/dev/null 2>&1
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 365 -extfile ext.cnf >/dev/null 2>&1

# 3. Самоподписанный сертификат (не доверенный backend — негативный тест)
openssl req -x509 -newkey rsa:2048 -nodes -keyout untrusted.key -out untrusted.crt -days 365 \
  -subj "/CN=smtp-tls" -addext "subjectAltName=DNS:smtp-tls,DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1

chmod 644 ca.crt server.crt untrusted.crt
chmod 600 ca.key server.key untrusted.key server.csr ext.cnf
rm -f ca.srl
echo "Сертификаты созданы в $OUT"
