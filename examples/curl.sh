#!/usr/bin/env bash
# Raw REST walkthrough with curl + jq. Usage:
#   NEXUS_EMAIL=you@example.com NEXUS_PASSWORD='your-password-1' ./examples/curl.sh
set -euo pipefail
API="${NEXUS_API_URL:-http://127.0.0.1:8080}"
: "${NEXUS_EMAIL:?set NEXUS_EMAIL}" "${NEXUS_PASSWORD:?set NEXUS_PASSWORD}"
creds=$(jq -n --arg e "$NEXUS_EMAIL" --arg p "$NEXUS_PASSWORD" '{email:$e,password:$p}')

echo "== health";  curl -s "$API/health" | jq .
echo "== login (or register)"
resp=$(curl -s -X POST "$API/api/v1/auth/login" -H 'content-type: application/json' -d "$creds")
if [ "$(jq -r '.error.code // empty' <<<"$resp")" = "invalid_credentials" ]; then
  resp=$(curl -s -X POST "$API/api/v1/auth/register" -H 'content-type: application/json' -d "$creds")
fi
TOKEN=$(jq -r .token <<<"$resp"); [ "$TOKEN" != "null" ] || { echo "$resp"; exit 1; }
AUTH=(-H "authorization: Bearer $TOKEN")

echo "== create project"
id=$(curl -s -X POST "$API/api/v1/projects" "${AUTH[@]}" -H 'content-type: application/json' \
  -d "{\"name\":\"Curl Demo $RANDOM\",\"description\":\"from curl.sh\"}" | tee /dev/stderr | jq -r .id)
echo; echo "== list";   curl -s "$API/api/v1/projects?limit=5" "${AUTH[@]}" | jq '.total, [.data[].slug]'
echo "== update";       curl -s -X PATCH "$API/api/v1/projects/$id" "${AUTH[@]}" -H 'content-type: application/json' -d '{"description":"patched"}' | jq .description
echo "== validation error"; curl -s -X POST "$API/api/v1/projects" "${AUTH[@]}" -H 'content-type: application/json' -d '{"name":""}' | jq .
echo "== delete";       curl -s -o /dev/null -w '%{http_code}\n' -X DELETE "$API/api/v1/projects/$id" "${AUTH[@]}"
echo "== logout";       curl -s -o /dev/null -w '%{http_code}\n' -X POST "$API/api/v1/auth/logout" "${AUTH[@]}"
