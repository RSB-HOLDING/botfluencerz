#!/usr/bin/env node

// The historical distribution embedded a test-only self-signed TLS private
// key for its loopback sandbox canary. Private-key material is intentionally
// omitted from the open-source snapshot. Generate ephemeral local TLS material
// before restoring this compatibility client.
throw new Error("Legacy stdio data-plane canary material is not included in the open-source snapshot.");
