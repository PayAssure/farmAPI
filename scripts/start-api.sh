#!/bin/sh

set -u

restart_delay=5
child_pid=""

terminate() {
  if [ -n "$child_pid" ] && kill -0 "$child_pid" 2>/dev/null; then
    kill -TERM "$child_pid" 2>/dev/null
  fi
  exit 0
}

trap terminate TERM INT

echo "Running database migrations..."
while true; do
  if npm run migrate:deploy; then
    echo "Database migrations completed."
    break
  fi

  echo "Database migration failed. Retrying in ${restart_delay} seconds..."
  sleep "$restart_delay"
done

echo "Starting PayAssure API..."
while true; do
  node dist/src/main.js &
  child_pid=$!
  wait "$child_pid"
  exit_code=$?
  child_pid=""

  echo "PayAssure API stopped unexpectedly (exit code ${exit_code}). Restarting in ${restart_delay} seconds..."
  sleep "$restart_delay"
done
