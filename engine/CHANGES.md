# 文字起こしと発話判定の WebAssembly

2027-01-01。いずれも Apache-2.0。ライセンスと依存の表示は [THIRD_PARTY.txt](../public/THIRD_PARTY.txt) と [runtime-notices.txt](../public/vendor/runtime-notices.txt) を参照。

- [chibi-runtime](https://github.com/simulacra-inc/chibi-runtime/tree/68ef4f982ff9c1d24f2bd9304882aa348679d175) の `crates/core` と `crates/asr-v2` を収録（Copyright 2026 Sakasegawa、[原文](CHIBI-LICENSE)）。[差分](timing.patch) は適用済み。上流の同じコミットのルートで `git apply timing.patch` により Rust の変更を再現できる。
- 全体認識で、候補ごとにトークンの発火フレームと対数確率を記録。候補の合流時に代表経路を引き継ぐ。出力の `events` は発火秒と対数確率の組、`indices` は表示文字からトークンへの対応。フィラーを展開した字は同じトークンを参照する。発火時刻は実際の発音の境界とは異なる。[chibi.js](../public/lib/chibi.js) で境界を推定する。
- [tinyasr](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) の `src/onnx.rs`、`src/vad.rs`、`src/kernels.rs` を使用。文字認識部分を除き、標準ライブラリと発話判定用の浮動小数点演算に絞った。判定は通常の SIMD 演算に統一。`src/lib.rs` が塊ごとに状態を初期化し、末尾をゼロで埋め、512 サンプルごとの確率を 40 ms ごとのフラグに変換する。
- [chibi-asr-v2-int8.gguf](https://huggingface.co/simulacra-inc/chibi-asr-v2/blob/b5cf8b5720f7027f63cd4c2f6a670cb41dd10be0/chibi-runtime/chibi-asr-v2-int8.gguf) の SHA-256 は `bb75d87423529301c7d666af5e356277a72989445db98236bfdeea42967bbca6`。Silero VAD は従来の `silero_vad.onnx.gz`。どちらも配信断片から `node tools/pack.mjs --unpack` で復元できる。

## 再ビルド

リポジトリのルートで実行。Rust 1.101.0 と wasm-bindgen CLI 0.2.130 を使用。通常の利用にはビルド不要。

```sh
rustup toolchain install 1.101.0 --target wasm32-unknown-unknown
export RUSTUP_TOOLCHAIN=1.101.0
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo test --manifest-path engine/Cargo.toml --workspace --release --locked
bash engine/web/build.sh
git diff --exit-code -- public/vendor/chibi.js public/vendor/chibi.wasm public/vendor/chibi-relaxed.wasm
npm run predeploy
```

ビルドは `engine/Cargo.lock` の版を固定して使用する。通常 SIMD と relaxed SIMD の JS が同じことを確認し、両方の WASM と共通の JS を `public/vendor/` に出力する。配信時はモデルをバイト列で渡す。上流のモデル取得用 JS は使わない。
