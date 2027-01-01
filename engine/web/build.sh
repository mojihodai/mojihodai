#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
test "$(wasm-bindgen --version)" = "wasm-bindgen 0.2.130" || { echo "wasm-bindgen 0.2.130 が必要です" >&2; exit 1; }
for build in simd relaxed; do
  features=+simd128
  if [ "$build" = relaxed ]; then features=+simd128,+relaxed-simd; fi
  export RUSTFLAGS="-C target-feature=$features --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/engine"
  cargo build --locked --release --lib --target wasm32-unknown-unknown --target-dir "target/$build"
  wasm-bindgen --target web --no-typescript --remove-name-section --remove-producers-section \
    --out-dir "target/$build" "target/$build/wasm32-unknown-unknown/release/moji_asr.wasm"
done
# 両方のバイナリで同じ JS を使えることを確かめてから配布する。
cmp target/{simd,relaxed}/moji_asr.js
cp target/simd/moji_asr.js ../public/vendor/chibi.js
cp target/simd/moji_asr_bg.wasm ../public/vendor/chibi.wasm
cp target/relaxed/moji_asr_bg.wasm ../public/vendor/chibi-relaxed.wasm
