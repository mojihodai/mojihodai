# tinyasr からの変更点

- 元: https://github.com/dkaraush/tinyasr コミット `c2e03f26442ab2e4b9e14c3919a85eede2f86d84`（Apache-2.0）
- 変更日: 2026-12-29
- 内容: 日本語を 1 文字ずつの単位として扱い（1 文字ごとの時刻が得られる）、「。」「？」「！」を文の終わりとして扱う。変えたのは `src/` の `file.rs`、`model.rs`、`session.rs`、`text.rs`。`tinypar.rs` は、テストが読むファイルの場所を相対パスに変えただけ。これを除いた差分は [japanese.patch](japanese.patch)。
- `public/vendor/tinyasr*.wasm` は、このフォルダの `web/build.sh` で作ったもの（Rust stable と nightly + rust-src、`wasm32-unknown-unknown` が必要）。
- モデル `models/ja.tzf.gz`（配信用は `public/data/` に分割）は https://huggingface.co/TelegramMessenger/TinyASR のものを変更せずに使用。
