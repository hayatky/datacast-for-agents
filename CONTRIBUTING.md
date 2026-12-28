# 放送局の調査と貢献方法

未対応局の[構造を Issue で報告する](#未対応局の構造を報告する)だけでも歓迎します。デコーダーを実装する方は「[コードを変更する場合](#コードを変更する場合)」もご覧ください。

実放送で確認済みの対応局は NHK総合・東京（`nhk-g-tokyo`）と TOKYO MX（`tokyo-mx`）です。ほかの NHK 地域局や BS 局は、実放送で表の構造と値の意味を確認してからデコーダーを追加します。

## 未対応局の構造を報告する

> [!WARNING]
> Issue や Pull Request に、録画 TS、抽出した BML・BTB、記事の見出しや本文、株価などの市況データを添付・転載しないでください。
> 出力 JSON の全体や実行ログも貼らず、**手順 4 の項目だけ**を共有してください。

**1. 録画をリポジトリの外に用意する**

正当に利用できる、データ放送を含む MPEG-2 TS ファイルを用意します。以下の `/path/to/recorded.ts` は録画のパスに置き換えてください。

**2. 構造メタデータを抽出する**

Node.js 24 以上と npm を使い、リポジトリのルートで実行します。BML・BTB をファイルに書き出さないよう、`--dump-dir` は付けません。

```sh
npm ci
npm run inspect-ts -- /path/to/recorded.ts
```

出力 JSON の `services` 配列を確認します。サービスが 1 つなら、手順 4 に進んでください。

**3. サービスが複数ある場合は対象を絞る**

`services` から対象の `serviceId` を探し、次の `<id>` をその番号（1〜65535）に置き換えて再実行します。

```sh
npm run inspect-ts -- /path/to/recorded.ts --service-id "<id>"
```

**4. Issue に記載する項目を選ぶ**

局名、受信地域（都道府県程度）、収録時期、録画の長さを記載します。JSON からは、対象のサービスに関係する次の項目だけを抜き出してください。

| JSON の配列 | 対象の選び方 | 記載する項目 |
| --- | --- | --- |
| `services` | 調査したサービス | `serviceId`、`pmtPid` |
| `components` | 上と同じ `serviceId` | `serviceId`、`pid`、`componentTag`、`dataComponentId` |
| `modules` | 対象のコンポーネントと同じ `pid` | `moduleId`、`size`、`files` の件数、各ファイルの `contentType` |

**投稿前に、個人情報や受信サーバーの接続先が含まれていないことを確認してください。**

> [!TIP]
> NHK 地域局では、東京で確認した全国向けカルーセルのどの表を再利用できるか調べます。目印は `componentTag` の `0x60`（JSON では 10 進数の `96`）です。全国で同じ内容を放送する BS 局も追加候補です。

## コードを変更する場合

[放送局の追加手順](docs/architecture.md#放送局を追加する)に沿って実装します。テストには合成データを使ってください。

> [!IMPORTANT]
> 録画 TS や放送本文はリポジトリの外に置いてください。`src/`、`scripts/`、`test/` 配下の `.ts` は TypeScript ファイルとして Git の追跡対象になります。

Node.js 24 以上で、リポジトリのルートから次を実行します。初回やロックファイルの変更後は、先に `npm ci` を実行してください。

```sh
npm run typecheck && npm run build && npm test
```

**Pull Request を出す前に**

- [ ] 型チェック、ビルド、テストがすべて成功した。
- [ ] 変更に録画や放送本文が含まれていない。
- [ ] Pull Request に、実放送で確認できた範囲と未確認の点を分けて記載した。
