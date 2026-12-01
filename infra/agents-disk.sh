#!/usr/bin/env bash
# The agents' disk: a persistent disk attached to the agents box that holds every agent's home (its memory, its
# transcripts, its repositories, its scratch and its sign-in), with a daily snapshot schedule. A laptop in the cloud:
# the home survives restarts, image rolls and a rebuilt box. Created once by a person; the boot script
# (agents-boot.sh) formats it on first use and mounts it at /mnt/disks/chorus. Idempotent.
#
#   PROJECT=ai-tech-solutions-479919 infra/agents-disk.sh          # create the disk, schedule snapshots, attach it
#   SIZE=200GB infra/agents-disk.sh                               # a bigger disk (a disk can grow later, never shrink)
set -euo pipefail
PROJECT="${PROJECT:?set PROJECT}"
REGION="${REGION:-us-east1}"
ZONE="${ZONE:-us-east1-b}"
BOX="${BOX:-chorus-agents}"
DISK="${DISK:-${BOX}-data}"
SIZE="${SIZE:-100GB}"
TYPE="${TYPE:-pd-balanced}"
POLICY="${POLICY:-${BOX}-daily}"
say() { printf '\n== %s\n' "$*"; }

say "disk: ${DISK} (${SIZE}, ${TYPE}, ${ZONE})"
if gcloud compute disks describe "$DISK" --zone "$ZONE" --project "$PROJECT" >/dev/null 2>&1; then echo "  exists"; else
  gcloud compute disks create "$DISK" --size "$SIZE" --type "$TYPE" --zone "$ZONE" --project "$PROJECT" >/dev/null && echo "  created"
fi

say "snapshot schedule: ${POLICY} (daily, kept 14 days, kept if the disk is ever deleted)"
if gcloud compute resource-policies describe "$POLICY" --region "$REGION" --project "$PROJECT" >/dev/null 2>&1; then echo "  exists"; else
  gcloud compute resource-policies create snapshot-schedule "$POLICY" --region "$REGION" --project "$PROJECT" \
    --max-retention-days 14 --on-source-disk-delete keep-auto-snapshots --daily-schedule --start-time 07:00 --storage-location "$REGION" >/dev/null && echo "  created"
fi
if gcloud compute disks describe "$DISK" --zone "$ZONE" --project "$PROJECT" --format 'value(resourcePolicies)' | grep -q "$POLICY"; then echo "  on the disk"; else
  gcloud compute disks add-resource-policies "$DISK" --resource-policies "$POLICY" --zone "$ZONE" --project "$PROJECT" >/dev/null && echo "  put on the disk"
fi

say "attach to ${BOX} as device chorus-data"
if gcloud compute instances describe "$BOX" --zone "$ZONE" --project "$PROJECT" --format 'value(disks.deviceName)' | tr ';' '\n' | grep -qx chorus-data; then echo "  attached"; else
  gcloud compute instances attach-disk "$BOX" --disk "$DISK" --device-name chorus-data --zone "$ZONE" --project "$PROJECT" >/dev/null && echo "  attached"
fi
echo
echo "the boot script formats and mounts it at the next reset (a deploy resets the box): gcloud compute instances reset $BOX --zone $ZONE --project $PROJECT"
