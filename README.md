# もじほうだい

**https://mojihodai.com**

ブラウザだけで使える、無料・無制限の文字起こしです。音声も文章も、外部に送りません。

![もじほうだいの最初の画面](docs/start.png)

## できること

- **音声・動画を日本語の文章にする**: MP3、M4A、WAV、MP4、MOV など。登録は不要で、時間や回数の制限はありません
- **話した人ごとに分ける**: 最大 8 人。名前を付けたり、あとから直したりできます
- **聞きながら直す**: 文を選ぶと、その場所から再生できます。処理を待つ間も聞けます
- **間違いをまとめて直す**: 人名や専門用語を辞書に登録すると、次回から自動で直ります。CSV でまとめて登録できます
- **書き出す**: Markdown、テキスト、字幕（SRT・VTT）、CSV、JSON
- **話者分けを待つ間に書き出す**: 文字起こしが終われば先にコピー・保存でき、あとから話者つきの完成版も書き出せます

## 音声と文章の扱い

- 文字起こしは、すべてお使いの端末の中で行います。音声や文章を受け取るサーバーはありません
- ブラウザの設定（Content Security Policy）で、ほかのサイトへの通信を止めています（[public/_headers](public/_headers)）
- 音声は保存しません。文字起こしの結果は、新しいものから 30 件までブラウザに保存します
- 広告や、見ている人を追跡する解析は入れていません

初めて使うときに約 41 MB、話した人ごとに分けるときはさらに約 79 MB のデータをダウンロードします。2 回目からは、ブラウザに保存したものを使います。

文字起こしの所要時間は端末や録音によって変わります。MacBook Pro（M5 Pro）の Chromium で、1 時間の録音に約 2 分かかった例があります。話者分けには別に時間がかかります。

## 苦手なこと

- 固有名詞、小さい声、雑音の多い録音では、間違いが増えます
- 一部の漢字（「捗」「曖」「脆」「稟」など）は出せません。辞書で補えます
- 6 人以上の会話や、声が重なる録音では、話した人をうまく分けられないことがあります
- 長い録音は端末のメモリを多く使うので、パソコンをおすすめします

## キーボードの操作

| キー | 動作 |
| --- | --- |
| スペース | 再生と一時停止 |
| ← → | 5 秒戻る、進む |
| 文を選んで Enter | 編集を始める、確定する |
| 編集中の Tab | 次の文へ（Shift + Tab で前の文へ） |
| 編集中の ⌘ / Ctrl + Enter | その文を再生 |
| Esc | 編集の取り消し |
| ⌘ / Ctrl + Z | 元に戻す |

## 手元で動かす

[Node.js](https://nodejs.org/) が必要です。追加でインストールするパッケージはありません。

```sh
git clone https://github.com/mojihodai/mojihodai.git
cd mojihodai
npm start        # http://localhost:8080
npm test
```

## 仕組み

ビルドの不要な HTML、CSS、JavaScript だけで作っています。

| 段階 | 使っているもの |
| --- | --- |
| 読み込み | [mediabunny](https://github.com/Vanilagy/mediabunny) と WebCodecs で 16 kHz モノラルに変換 |
| 区切り | 6〜12 秒ごとに、静かな所で分割 |
| 文字起こし | [TinyASR](https://github.com/dkaraush/tinyasr) を日本語向けに変更したもの（WebAssembly） |
| 抜けの補正 | 認識した単語の音量と、文字がない区間の静かな部分の音量を基に、声がありそうな所を認識し直す |
| 話者の分離 | [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) の 4bit 版（ONNX Runtime Web） |

| 場所 | 中身 |
| --- | --- |
| `public/app.js`、`public/ui/` | 画面 |
| `public/lib/`、`public/workers/` | 音声の読み込み、文字起こし、話者の分離、書き出し |
| `public/data/` | 分割したモデル |
| `engine/` | 変更した TinyASR のソース（[変更点](engine/CHANGES.md)） |
| `tools/`、`test/` | モデルの分割、公開前の検査、テスト |

### 自分のサイトに置く

`public/` を静的ファイルとして配信すれば動きます。先に `npm run source` を実行すると、画面からリンクしているソース一式（`public/source.tar.gz`）ができます。

- Cloudflare Workers なら `npm run deploy` で公開できます。`wrangler.jsonc` の `name` と `routes`（ドメイン）は、自分のものに変えてください
- `public/_headers` に対応していない配信先では、通信を止める設定などを、配信先の方法で付けてください。並列計算に必要なヘッダーは `sw.js` が補います

### モデルを差し替える

`models/` に元のファイルを置いて `npm run pack` を実行します。`node tools/pack.mjs --unpack` で、`public/data/` から元のファイルに戻せます。

## 不具合の報告

[Issues](https://github.com/mojihodai/mojihodai/issues) に書いてください。**誰でも見られる場所なので、録音、文字起こしの文章、個人情報は貼らないでください。**

## 作った人

[@ouchi](https://x.com/ouchi)

## ライセンス

Copyright 2026 The Mojihodai Authors

[Apache License 2.0](LICENSE) です。使っているモデルとライブラリには、それぞれのライセンスがあります。一覧は [public/THIRD_PARTY.txt](public/THIRD_PARTY.txt) をご覧ください。再配布するときは、このファイルと `public/vendor/` にある表示のファイルも一緒に渡してください。

ポッドキャスト出演者の声や画面を含む紹介動画（`public/media/intro.mp4`）と、そのサムネイル（`public/media/intro.png`）は Apache-2.0 の対象外です。ナレーションには AI 音声を使っています。配布用ソース（`public/source.tar.gz`）にはどちらも含めていません。
