#!/bin/sh
# Wait until an isolated Compose project is ready for tests, with a hard deadline.
#
#   scripts/wait-for-stack.sh <project> <api-base-url> <web-base-url> [timeout-seconds]
#
# Ready means: /health/ready answers 200 with PostgreSQL and RabbitMQ "ok", the
# frontend answers 200, and the project's worker container reports "healthy".
set -eu

project=${1:?usage: wait-for-stack.sh <project> <api-url> <web-url> [timeout]}
api=${2:?api url required}
web=${3:?web url required}
timeout=${4:-300}

case "$project" in
  "" | commerse-os)
    echo "wait-for-stack: refusing project '$project'; it is not an isolated project" >&2
    exit 2
    ;;
esac

container_for() {
  docker ps -q \
    --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.service=$1"
}

worker_health() {
  ids=$(container_for worker)
  count=$(printf '%s\n' "$ids" | grep -c . || true)
  if [ "$count" -ne 1 ]; then
    echo "missing"
    return
  fi
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$ids"
}

deadline=$(( $(date +%s) + timeout ))
while :; do
  ready=$(curl -fsS --max-time 5 "$api/health/ready" 2>/dev/null || true)
  web_ok=no
  if curl -fsS --max-time 5 -o /dev/null "$web/" 2>/dev/null; then web_ok=yes; fi
  worker=$(worker_health)
  case "$ready" in
    *'"postgres":"ok"'*'"rabbitmq":"ok"'*)
      if [ "$web_ok" = yes ] && [ "$worker" = healthy ]; then
        echo "stack $project is ready"
        exit 0
      fi
      ;;
  esac
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "stack $project was not ready after ${timeout}s (api: ${ready:-no answer}; web: $web_ok; worker: $worker)" >&2
    docker ps -a --filter "label=com.docker.compose.project=$project" \
      --format '{{.Names}}\t{{.Status}}' >&2
    exit 1
  fi
  sleep 3
done
