#!/bin/sh
# Build the emulator package, dist-emu/x2heart-emu.tgz: emu.mjs, an esbuild bundle of
# emu/main.ts with bleno left out, and emu/package.json, which installs bleno.  The tarball
# holds no time, owner or order of its own, so a build of unchanged sources gives the same
# bytes and scripts/deploy-demo.sh sends nothing.  Run it from pwa/.
set -eu
rm -rf dist-emu
mkdir -p dist-emu/package
esbuild emu/main.ts --bundle --platform=node --format=esm --target=node20 \
    --external:@stoprocent/bleno --banner:js='#!/usr/bin/env node' \
    --log-level=warning --outfile=dist-emu/package/emu.mjs
cp emu/package.json dist-emu/package/
chmod 755 dist-emu/package/emu.mjs
chmod 644 dist-emu/package/package.json
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u+rwX,go+rX,go-w -C dist-emu -cf - package \
    | gzip -n -9 > dist-emu/x2heart-emu.tgz
echo "dist-emu/x2heart-emu.tgz: $(wc -c < dist-emu/x2heart-emu.tgz) bytes"
