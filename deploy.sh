# Run on the EC2 instance by the deploy workflow through SSM Run Command, as
# root. The workflow puts DEPLOY_PATH and SOURCE_URI above this in the script.
set -euo pipefail

: "${DEPLOY_PATH:?}" "${SOURCE_URI:?}"

archive="$(mktemp)"
trap 'rm -f "$archive"' EXIT
aws s3 cp "$SOURCE_URI" "$archive"

mkdir -p "$DEPLOY_PATH"
cd "$DEPLOY_PATH"
test -f .env || { echo "missing $DEPLOY_PATH/.env on the server" >&2; exit 1; }

# Replace the source tree but keep the server's own .env.
find . -mindepth 1 -maxdepth 1 ! -name .env -exec rm -rf {} +
tar -xzf "$archive" -C "$DEPLOY_PATH"

docker compose up -d --build --remove-orphans
docker image prune -f

port="$(grep -E '^PORT=' .env | cut -d= -f2 || true)"
for _ in $(seq 1 24); do
  if curl -fsS "http://127.0.0.1:${port:-3000}/api/health" > /dev/null; then
    echo "API is healthy"
    exit 0
  fi
  sleep 5
done

echo "API did not become healthy; recent logs:" >&2
docker compose ps
docker compose logs --tail=100 api
exit 1
