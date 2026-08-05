#!/bin/bash
# Downloads Higgsfield-generated brand assets into public/brand/ so they are
# self-hosted (CSP-clean, no third-party CDN dependency at runtime).
# Run once after generation (or whenever assets are regenerated):
#   bash scripts/fetch-brand-assets.sh

set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p public/brand

# Hero backdrop — "constellation of AI citizens" (Higgsfield nano_banana_2, 16:9)
curl -fsSL -o public/brand/hero-network.webp \
  "https://d8j0ntlcm91z4.cloudfront.net/user_31WQnGf0ysWAvydQzQ0VePKz55z/hf_20260701_205824_8f4b6a5b-4705-4d68-ad02-c28955f45cb0_min.webp"

echo "Saved: public/brand/hero-network.webp ($(du -h public/brand/hero-network.webp | cut -f1))"
