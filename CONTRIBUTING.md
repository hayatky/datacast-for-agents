# 放送局の調査と貢献方法

現在の対応局は、実放送で確認した NHK総合・東京（`nhk-g-tokyo`）と TOKYO MX（`tokyo-mx`）の 2 局です。ほかの NHK 地域局や BS 局は、実放送で表の構造と値の意味を確認してからデコーダーを追加します。

## 未対応局の構造を報告する

**Issue や Pull Request に録画した TS、抽出した BML・BTB、放送された記事の見出し・本文や株価などの市況データを添付・転載しないでください。** 構造メタデータの報告だけでも歓迎します。

1. **録画をリポジトリの外に用意する**
   正当に利用できる、データ放送を含む MPEG-2 TS ファイルをリポジトリ外のディレクトリに置きます。

2. **構造メタデータを抽出する**
   Node.js 24 以上で、リポジトリのルートから次のコマンドを実行します。放送の生データ（BML・BTB）をファイルへ書き出さないよう、`--dump-dir` は付けません。

   ```sh
   npm ci
   npm run inspect-ts -- /path/to/recorded.ts
   ```

3. **サービスが複数ある場合は対象を絞る**
   出力 JSON の `services` 配列で対象の `serviceId` を確認し、次の `<id>` をその番号（1〜65535）に置き換えて再実行します。

   ```sh
   npm run inspect-ts -- /path/to/recorded.ts --service-id <id>
   ```

4. **必要な構造項目だけを Issue に記載する**
   局名、受信地域（都道府県程度）、収録時期と長さを記し、出力 JSON から次の項目だけを抜き出します。出力全体や実行ログは貼らず、個人情報や接続先が含まれていないことを確認してください。
   - `services` の `serviceId` と `pmtPid`
   - `components` の `serviceId`、`pid`、`componentTag`、`dataComponentId`
   - 同じ `pid` の `modules` にある `moduleId`、`size`、`files` の件数、および各要素の `contentType`

NHK 地域局では、東京で確認した全国向けカルーセル（コンポーネントタグ `0x60`、JSON 出力では 10 進数の `96`）のどの表を再利用できるか調べます。全国で同じ内容を放送する BS 局も追加候補です。

## コードを変更する場合

[放送局の追加手順](docs/architecture.md#放送局を追加する)を参照し、確認できた範囲と未確認の点を Pull Request に書いてください。

- テストには合成データを使い、録画 TS や実放送の本文をリポジトリに含めないでください（`src/`、`scripts/`、`test/` 配下の `.ts` は TypeScript ファイルとして Git の追跡対象です）。
- Node.js 24 以上で `npm run typecheck && npm run build && npm test` を実行し、すべての検査が通ることを確認してください。
