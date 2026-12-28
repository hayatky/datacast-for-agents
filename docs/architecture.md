# データ放送を JSON に変換する仕組み

`fetch` は実行ごとに 1 つの入力を開き、同じ局で選んだ全トピックに必要なモジュールをまとめて収集する。必要なデータがそろい次第、入力を閉じてから局別のデコーダーで JSON へ変換する。受信状態はプロセス内だけで保持し、次の実行へ持ち越さない。

```mermaid
flowchart LR
  subgraph client["呼び出し側"]
    skill["Agent Skills"] --> cli["単発 CLI"]
    cli --> out["標準出力 (JSON)"]
    cli --> err["標準エラー出力 (ログ・エラー JSON)"]
  end
  subgraph core["実行制御"]
    reg["局・トピック選択<br/>(getStation / selectTopics)"] --> run["収集と復号の制御<br/>(runExtraction)<br/>早期終了・タイムアウト・入力解放"]
  end
  subgraph input["入力 (TsInput)"]
    live["生放送入力<br/>(MirakurunInput)"]
    file["録画ファイル入力<br/>(TsFileInput)"]
    future["BonDriverProxyEx (未実装)"]
  end
  subgraph arib["放送規格の共通処理"]
    lib["ARIB パーサー<br/>(@danything/arib)"] --> collect["カルーセル収集<br/>(CarouselCollector)<br/>TS・DSM-CC"]
    btb["バイナリ表パーサー<br/>(BinaryTable)<br/>行長検証・DRCS 置換"]
  end
  subgraph stations["局別の変換"]
    schema["表・コード定義<br/>(schemas/*.json)"] --> dec["局別デコーダー<br/>(nhk-g-tokyo / tokyo-mx)"]
    other["ほかの民放・BS (拡張例)"] -.-> dec
  end
  cli --> reg
  live --> collect
  file --> collect
  future -.-> collect
  run -->|収集を制御| collect
  collect -->|収集結果| dec
  btb -->|表の読み取り| dec
  dec -->|データ・発表時刻| run
  run -->|応答| cli
```

実線は現行の処理と依存関係、破線は将来の拡張例を示す。Agent Skills は利用者の依頼に応じて CLI の引数を選び、Docker または Node.js で実行するための手順である。放送データの解釈は局ごとに定義したスキーマとデコーダーだけで行い、AI モデルや放送内の BML スクリプト実行には依存しない。

## 設定ファイルとトピックごとのオプション

`services` と `fetch` は設定読み取り処理（[config.ts](../src/core/config.ts)）を通じて TOML 設定を読み込む。CLI が設定ファイルを作成・更新することはない。

- **ファイルの探索順**: `--config`、環境変数 `DATACAST_CONFIG`、既定パスの順に 1 つを選ぶ。既定パスは、`XDG_CONFIG_HOME` が絶対パスで設定されている場合は `$XDG_CONFIG_HOME/datacast-for-agents/config.toml`、それ以外は `$HOME/.config/datacast-for-agents/config.toml` である。既定パスにファイルが存在しない場合は空の設定で続行し、明示したパスの読み込みに失敗した場合は終了する。`--no-config` で読み込みを省略できる（`--config` とは併用不可）。
- **値の優先順位**: CLI 引数 → 環境変数 → 設定ファイル → 組み込みの既定値の順に優先する。接続先 URL は `--mirakurun`、`DATACAST_MIRAKURUN_URL`、`mirakurun.url` の順で解決し、`--priority` は `mirakurun.priority` を上書きする。`--ts` 指定時も設定ファイル自体は読み込むが、接続先と優先度は使わない。
- **既定地域の適用範囲**: CLI で地域（`--region` または `--postal-code`）を指定しなかった場合に限り、NHK の `weather` と `disaster` へ設定ファイルの既定地域（`defaults.postal_code` または `defaults.region`）を適用する。同時に指定した `news` や `traffic` には適用しない。
- **全国の気象警報・注意報の取得（`--all-regions`）**: `disaster` を含む実行で `--all-regions` を指定すると、`disaster` の地域絞り込み（`warnings` 対象）だけを解除し、既定地域を渡さない。`weather,disaster --all-regions` のように併用した場合でも、`weather` には `[defaults]` の地域がそのまま適用され、接続先 `mirakurun.url` も有効に働く。`--region` や `--postal-code` との併用は拒否する。
- **トピック別オプションの一貫性**: 実行制御（[runExtraction](../src/core/runner.ts)）は、各トピックに個別のオプション（`topicOptions`）があればそれを、なければ共通オプション（`options`）を参照する。必要モジュールの選択、収集完了の判定、復号の 3 段階で必ず同じ値を使う。

## 収集から出力まで

1. **局・トピックの解決と入力の準備**
   [CLI](../src/cli/index.ts) が[登録済みの局](../src/stations/index.ts)から対象の局とトピックを選び、オプションとサービス ID を検証する。`fetch` は対象局だけを動的インポート（`getStation`）し、`stations` と `services` のみ全局を読み込む（`listStations`）。
   - **生放送**: 複合 ID（`ネットワーク ID × 100000 + サービス ID`）を使い、`/api/services/{id}/stream?decode=1` へ直接接続する。複合 ID を明示せず HTTP 404 が返った場合だけ、同じ期限内に `/api/services` を照会する。ネットワーク ID とサービス ID が一致する別 ID が 1 件見つかればその ID へ切り替え、該当なしまたは同一 ID の場合は `SERVICE_NOT_FOUND`、複数一致した場合は `AMBIGUOUS_SERVICE` を返す。
   - **録画**: 指定されたファイルを直接開く。
   どちらの入力も共通インターフェース（[TsInput](../src/input/types.ts)）を通じて TS のバイト列を収集処理へ渡す。

2. **カルーセルの選択的な収集**
   実行制御（[runExtraction](../src/core/runner.ts)）は、各トピックの必須モジュール（`requiredModules`）と任意モジュール（`optionalModules`）を集め、コンポーネントタグとモジュール ID の組で重複を除く。例えば TOKYO MX の `indices,fx` はモジュール 4096 を共有する。カルーセル収集器（[CarouselCollector](../src/arib/carousel.ts)）は対象サービスの PAT・PMT からデータ放送の PID を特定し、収集対象に絞って DSM-CC のブロックからモジュールを組み立てる。

3. **早期終了とタイムアウト**
   **収集を止める条件は、選択した全トピックの完了判定（`isComplete`）が真になることである。** 必要なモジュールがそろえば、録画の末尾や次の送出周期を待たずに収集を終える。
   - `--timeout` は入力を開いてから全トピックの収集が完了するまでの共通期限であり、既定値は選択したトピックの `defaultTimeoutMs` の最大値となる。入力の終了処理と復号はこの期限の対象外である。
   - 必要なモジュールがそろう前に入力が終了した場合は `REQUIRED_MODULES_MISSING`（終了コード 5）、期限を超過した場合は `TIMEOUT`（終了コード 4）を返す。収集処理が返すこれらのエラーでは不足した必須モジュールを `details.missing` に格納する（接続段階でタイムアウトした場合は含まれないことがある）。

4. **確実なリソース解放**
   成功・失敗・中断のいずれの場合でも、収集処理の `finally` でタイマーを解除し、処理を中断して `await input.close()` を呼ぶ。生放送入力（[MirakurunInput](../src/input/mirakurun.ts)）は HTTP ストリームをキャンセルし、受信サーバーがチューナーを解放できるようにする。ほかの利用者によるチューナーの使用状態は制御しない。

5. **復号と共通応答の組み立て**
   各トピックの `decode` がバイナリ表を読み取り、列の意味・単位・欠損値を解釈する。実行制御が取得時刻（`fetchedAt`）、TOT から得た放送時刻（`broadcastTime`）、入力種別、処理時間、重複を除いた使用モジュール一覧（`meta.modulesUsed`）を加え、[共通の応答形式](../src/core/types.ts)へまとめる。
   - 単一トピック指定では `topic`・`data`・`publishedAt` をトップレベルに置く。
   - 複数トピック指定では `topics` と `results[トピック名]`（`data`・`publishedAt`）を返す。
   - いずれか 1 つのトピックでも復号に失敗した場合、部分結果は成功として返さない。[出力と終了コード](../README.md#出力と終了コード)の規約は入力方式によらず共通である。

### チューナーの空きを待つ処理

Mirakurun クライアント（[MirakurunClient](../src/input/mirakurun.ts)）は、ストリーム接続要求が HTTP 503（`TUNER_BUSY`）になった場合だけ、0.5 秒、1 秒、以降 2 秒ずつ待って再試行する。次の待ち時間が残り時間以上なら再試行せず `TUNER_BUSY` を返す。待機中も中断でき、再試行によって収集期限は延長しない。実行間でロックや待ち行列は共有せず、`services` の一覧取得にはこの再試行を適用しない。

## 局固有の復号設計

### NHK の予報日時を決める処理

NHK の天気デコーダー（[weather.ts](../src/stations/nhk-g-tokyo/weather.ts)）は、放送波の TOT から得た日本時間を基準とし、前月・当月・翌月の範囲から表の「日」に一致する日付を特定する。許容範囲は次のとおりである。

- **発表日時**（`hourlyIssued.at`、`threeHourlyIssued.at`、`weeklyIssued.at`、`windWave.at`）: 基準日の 7 日前〜翌日
- **時間別予報の時刻**（`hourly[].time`、`threeHourly[].time`）: 基準日の前日〜3 日後
- **週間予報の日付**（`weekly[].date`）: 基準日の前日〜10 日後（曜日も一致するものに限る）

年をまたぐ場合も含め、実行環境の時計やタイムゾーンには依存しない。候補が 1 つに決まらない項目は `null` を返す。また、TOT を受信する前に必要なモジュールがそろって収集が完了すると、`broadcastTime` とこれらの日時はすべて `null` になり、取得時刻 `fetchedAt` からは補わない。

## データの破損や誤読を防ぐ仕組み

- **TS の連続性**: PID ごとにペイロードを持つパケットの連続性カウンターを検査する。重複パケットは読み飛ばし、不連続やエラーを検出した場合はその PID のセクション組み立てをやり直す。
- **DSM-CC の世代と長さ**: モジュール情報を伝える DII とデータを運ぶ DDB を、PID・ダウンロード ID・モジュール ID で対応付ける。DII のダウンロード ID の上位 4 ビット（データイベント ID）が変わったら、その PID の完成済み・収集中のモジュールと再試行情報を破棄し、予約容量を解放する。同じ世代の異なるダウンロード ID は併存できる。バージョンが異なるブロックや、最終ブロックの残りサイズを考慮した期待長と一致しないブロックは破棄する。
- **BTB の行数**: 短い行が大量に並ぶ場合のメモリ消費を抑えるため、1 表の上限を 16,384 行とし、超過した行の配列を作る前にエラーを返す。[NHK の市区町村表](specs/nhk-g-tokyo.md)の 1,939 行や [TOKYO MX の銘柄表](specs/tokyo-mx.md)の 4 市場合計 4,286 行に対して余裕を持たせた。
- **NHK の防災情報**: `city-keiho26.btb` の同一地域で警報・注意報の値が異なる場合や、`eq-condition.btb` の同一キーで地震・津波の条件が異なる場合は `INVALID_BTB` とする。同じ値の重複は許容する。
- **BTB の行境界**: 両局のデコーダーはバイナリ表パーサー（[BinaryTable](../src/arib/binary-table.ts)）へ `strictRowLength: true` を渡す。宣言された行長を超える読み取りに加え、全列を読み終えても行末に余分なバイトが残る場合もエラーとする。放送側の列追加を見落としたまま古い定義で読み続ける事故を防ぐためである。
- **郵便番号の検証**: 郵便番号復号処理（[zip-code.ts](../src/arib/zip-code.ts)）は、`BinaryTable` が返す郵便番号検索用可変長フィールド（`Z:1V`）のバイト列を包含範囲と除外範囲へ復号する。[NHK の共通処理](../src/stations/nhk-g-tokyo/shared.ts)は 7 桁の番号が一致する市区町村を選ぶ。該当なしは `INVALID_POSTAL_CODE`、範囲の長さや組み合わせの異常は `INVALID_BTB` とする。
- **外字（DRCS）の限定適用**: [文字の復号処理](../src/arib/text.ts)には、対象の局・コンポーネントに対応する置換表だけを渡す。例えば NHK の道路交通用の置換表を他局や別トピックへ適用することはない。任意の外字フォントを自動認識する仕組みは持たない。
- **実行範囲の制限**: 放送内の BML や ECMAScript は実行しない。表の構造はリポジトリ内のスキーマで静的に定義し、受信した文字列をコマンドや指示として実行しない。

## 入力方式を追加する

例として、未実装の BonDriverProxyEx を接続する場合の手順を示す。

1. `src/input/` に `TsInput` を実装する。`sourceType` には応答の `meta.source` に入る識別子を設定し、`open(signal: AbortSignal): AsyncIterable<Uint8Array>` で選局して受信した TS を順に返す。局別の表の解釈は入力層へ入れない。
2. 接続待ちや読み取り中でも `AbortSignal` で中断できるようにし、`close(): Promise<void>` で選局リソースと接続を解放する。接続途中の失敗や、早期終了後に再度 `close()` が呼ばれた場合も安全に扱う。入力の失敗には [InputError](../src/core/errors.ts) を使う。
3. CLI の引数定義、許可オプション、ヘルプ、入力の選択処理を更新する。既存の入力方式（`--mirakurun` / `--ts`）との同時指定を拒否し、対象サービス ID と入力インスタンスを `runExtraction` へ渡す。
4. [入力のテスト](../test/input.test.ts)と[実行制御のテスト](../test/runner.test.ts)を参考に、合成 TS と模擬接続で通常終了、途中切断、早期終了、タイムアウト、中断時の解放を検証する。

## 放送局を追加する

ほかの地上民放や BS 局を追加する際は、既存局と同じ表構造やサービス選択方式が使えるかを先に確かめる。

1. 正当に受信した TS でサービス ID、ネットワーク ID、PMT、コンポーネントタグ、モジュール ID、ファイル名、BTB の列と行境界を確認する。確認した仕様と未確認事項を分けて `docs/specs/` に記録し、放送本文は転載しない。
2. [TOKYO MX のスキーマ](../schemas/tokyo-mx.json)を参考に、`schemas/<局ID>.json` へ局の識別情報とトピックごとの `modules`・`tables` を定義する。スキーマ読み込み処理（[schema-loader.ts](../src/core/schema-loader.ts)）に型の取り込み、`Schemas`、`loadSchema` が許可する局名、および `validateSchema` の局別検証分岐を追加する（`loadSchema` は初回読み込み時に JSON をキャッシュする）。[コアテスト](../test/core.test.ts)で `validateSchema` を呼び、局情報と表の構造を検証する。
3. `src/stations/<局ID>/` にトピックごとの `TopicExtractor` を実装し、CLI 用の `defaultTimeoutMs` を設定する。オプションによって必要な表が変わる場合も `requiredModules` と `isComplete` を整合させる。`decode` は行長と列を検証して `data` と `publishedAt` を返し、発表時刻が分からない場合は `null` とする。
4. 局の `index.ts` に `BroadcasterDefinition`、`acceptedServiceIds`、`remoteControlKeyId` を定義し、各トピックの `description` と `options` を設定する。[局の一覧](../src/stations/index.ts)へ動的インポートを登録し、新しい CLI 引数があれば解析処理も更新する。
5. [合成 TS のヘルパー](../test/synthetic-ts.ts)と架空の表を使い、正常系、欠損、不正な行長、別サービスとの混同、必須モジュール不足をテストする。`npm run typecheck && npm run build && npm test` を実行し、`node dist/cli/index.js stations` で登録内容を確認する。

## 依存関係とライセンスの境界

実行時の直接依存は、放送データを処理する `@danything/arib` と TOML を解析する `smol-toml` の 2 パッケージのみである。

- 局別のデコーダーや収集処理などの自作コードには **MIT** を適用する。
- 共通処理からパッケージとして利用する `@danything/arib` の対象ファイルには **MPL-2.0** が適用される。
- `smol-toml` は **BSD-3-Clause** である。
- `BinaryTable` と郵便番号の復号処理は MIT ライセンスの `otya128/web-bml` を基にしている。

コンテナに含める依存パッケージを更新する際は、[第三者ライセンス表記](../THIRD_PARTY_NOTICES.md)のバージョンと対応するソースコードの入手先もあわせて確認する。
