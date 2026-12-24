#!/usr/bin/env bash
# AA-1440: give the CRM one-off read task family the image the API deploy just rolled out.
#
# The family (AA-CIS-Infra modules/environment/crm_ops_read.tf, default aa-crm-dev-ops-read) runs the API image with no
# task role and only DATABASE_URL injected: the path the agent's read-only checks use instead of ECS exec into the API.
# Same rule as the API family: copy the LATEST ACTIVE revision Terraform registered and swap only the image, so its
# environment, secrets, roles and size stay as Terraform set them.
#
# Env: OPS_READ_FAMILY (the family), DEPLOY_IMAGE (the image the API now runs).
# Exit 0 when registered, and also when the family does not exist yet (before the Infra apply: a notice, the deploy
# stays green); exit 1 on any other failure (a red deploy, so a stale one-off image is never silent).
set -euo pipefail

: "${OPS_READ_FAMILY:?OPS_READ_FAMILY is required}"
: "${DEPLOY_IMAGE:?DEPLOY_IMAGE is required}"

td=$(mktemp)
err=$(mktemp)
trap 'rm -f "$td" "$td.new" "$err"' EXIT

if ! aws ecs describe-task-definition --task-definition "$OPS_READ_FAMILY" --query 'taskDefinition' --output json >"$td" 2>"$err"; then
  if grep -q 'Unable to describe task definition' "$err"; then
    echo "::notice::task definition family $OPS_READ_FAMILY does not exist yet (AA-CIS-Infra not applied): skipped"
    exit 0
  fi
  echo "::error::describe-task-definition $OPS_READ_FAMILY failed: $(head -c 300 "$err")"
  exit 1
fi

# family:revision only: the full ARN names the AWS account (public logs).
echo "base one-off read task definition: $(jq -r '.taskDefinitionArn | split("/") | last' "$td")"
[ "$(jq '.containerDefinitions | length' "$td")" = "1" ] || { echo "::error::expected exactly one container in $OPS_READ_FAMILY"; exit 1; }
# The family must stay without a task role: a revision that gained one would hand the container AWS credentials.
if [ "$(jq -r '.taskRoleArn // ""' "$td")" != "" ]; then
  echo "::error::$OPS_READ_FAMILY has a task role; the one-off read task must run without one (AA-1440): not registered"
  exit 1
fi

jq --arg img "$DEPLOY_IMAGE" \
  'del(.taskDefinitionArn,.revision,.status,.requiresAttributes,.compatibilities,.registeredAt,.registeredBy,.deregisteredAt) | .containerDefinitions[0].image = $img' \
  "$td" >"$td.new"
NEW_TD=$(aws ecs register-task-definition --cli-input-json "file://$td.new" --query 'taskDefinition.taskDefinitionArn' --output text)
echo "registered one-off read revision: ${NEW_TD##*/}"
