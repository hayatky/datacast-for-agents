# データ放送を JSON に変換する仕組み

`fetch` は同じ局の複数トピックを 1 回の受信で集める。**入力を閉じてから復号する**ため、JSON への変換中にチューナーを占有しない。

![生放送と録画のどちらも TsInput を通り、CarouselCollector がモジュールを組み立てる。局別デコーダーは BinaryTable と局別スキーマを使い、CLI が結果を JSON で出力する。](images/architecture.webp)

**青の実線**はデータの流れ、**灰色の破線**は実行制御を示す。中央の水色の範囲が 1 回の CLI 実行に相当する。生放送と録画のどちらか一方を入力とし、指定した局のデコーダーだけを使う。

CLI は成功時の JSON を標準出力へ、診断ログとエラーを標準エラー出力へ送る。呼び出し側は終了コードを確認してから結果を読み取る。

[設定の決まり方](#設定ファイルとトピックごとのオプション) · [収集と復号](#収集から出力まで) · [破損の検出](#データの破損や誤読を防ぐ仕組み) · [入力の追加](#入力方式を追加する) · [局の追加](#放送局を追加する)

| 処理 | 主な実装 | 役割 |
| --- | --- | --- |
| 選択 | [CLI](../src/cli/index.ts) | 局・トピック・引数を検証する |
| 入力 | [TsInput](../src/input/types.ts) | 生放送と録画を同じ形式のバイト列として渡す |
| 収集 | [CarouselCollector](../src/arib/carousel.ts) | 繰り返し届くデータから必要なモジュールを組み立てる |
| 復号 | [局別の処理](../src/stations/) と [スキーマ](../schemas/) | 表の列やコードを解釈する |
| 制御 | [runExtraction](../src/core/runner.ts) | 収集期限と入力の解放を管理し、結果をまとめる |

<details>
<summary>クラス間の依存関係と拡張箇所を見る</summary>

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

実線は現行の処理と依存関係、破線は将来の拡張例を示す。

</details>

Agent Skill は利用者の依頼に合わせて引数を選び、Docker または Node.js で CLI を実行する手順を示す。受信状態は次の実行に持ち越さない。復号には AI モデルを使わず、放送内の BML スクリプトも実行しない。

## 設定ファイルとトピックごとのオプション

### ファイルを選ぶ

`services` と `fetch` は [config.ts](../src/core/config.ts) で TOML を 1 つだけ読み込む。CLI はファイルを作成・更新しない。

| 優先順 | 参照するパス | 読み取れない場合 |
| --- | --- | --- |
| 1 | `--config` で明示したパス | エラーで終了 |
| 2 | 環境変数 `DATACAST_CONFIG` | エラーで終了 |
| 3 | 既定のパス | ファイルが存在しなければ空の設定で続行 |

`XDG_CONFIG_HOME` が絶対パスなら `$XDG_CONFIG_HOME/datacast-for-agents/config.toml`、それ以外は `$HOME/.config/datacast-for-agents/config.toml` を既定とする。`--no-config` は読み込みを省略し、`--config` との併用は拒否する。

### トピックごとに値を決める

CLI 引数、環境変数、設定ファイル、組み込みの既定値の順に優先する。

| 項目 | 優先する順序 |
| --- | --- |
| 接続先 | `--mirakurun` → `DATACAST_MIRAKURUN_URL` → `mirakurun.url` |
| 受信の優先度 | `--priority` → `mirakurun.priority` |
| NHK の天気・気象警報の地域 | `--region` または `--postal-code` → `defaults.region` または `defaults.postal_code` |

録画（`--ts`）でも設定ファイルは読み込むが、接続先と優先度は使わない。既定地域は `news` や `traffic` には適用しない。

> [!NOTE]
> `weather,disaster --all-regions` は **既定地域の天気と全国の気象警報・注意報** を同時に取得する。地域指定を外すのは `disaster` の `warnings` だけで、接続先も変わらない。`--all-regions` は `disaster` を含む場合に使え、`--region` や `--postal-code` とは併用できない。

[実行制御](../src/core/runner.ts)はトピック別の `topicOptions` があればそれを、なければ共通の `options` を使う。必要なモジュールの選択、収集完了の判定、復号の 3 段階で同じ値を参照する。

## 収集から出力まで

### 例：株価指数と為替を 1 回の受信で取得する

[受信サーバーの URL](../README.md#docker-で受信する) を環境変数に設定して実行する。

```sh
docker run --rm -e DATACAST_MIRAKURUN_URL \
  ghcr.io/hayatky/datacast-for-agents:latest fetch tokyo-mx indices,fx
```

TOKYO MX は株価指数と為替の表を**同じモジュール**に入れて送る。どちらもコンポーネントタグは `0x50`、モジュール ID は `4096`（`0x1000`）だ。このため、片方の取得が終わってからもう一度受信する必要はない。

![indices と fx が必要とするモジュール 4096 を一度だけ集め、入力を閉じる。株価指数 3 行と為替 2 行をそれぞれ復号し、1 つの JSON にまとめる。](images/shared-module.webp)

| トピック | [モジュール内の表](../schemas/tokyo-mx.json) | 復号する行 | JSON の格納先 |
| --- | --- | --- | --- |
| [`indices`](../src/stations/tokyo-mx/indices.ts) | `12seg-shisuu.btb` | 日経平均、TOPIX、日経平均先物 | `results.indices.data.items` |
| [`fx`](../src/stations/tokyo-mx/fx.ts) | `12seg-kawase.btb` | 米ドル円、ユーロ円 | `results.fx.data.items` |

**オレンジの破線**は、CLI が受信サーバーへの接続を閉じる時点を示す。図の下段はこの CLI によるチューナーの使用状況で、他の利用者が受信を続けている場合もある。

表の中身は入力を閉じた後に検証する。たとえば為替の表が 2 行でなければ、[行数の検証](../src/stations/tokyo-mx/shared.ts)で `INVALID_ROW_COUNT` となる。この場合、株価指数だけを成功として返すこともない。

### 1. 入力を開く

[CLI](../src/cli/index.ts) はオプションとサービス ID を検証する。`fetch` は[登録済みの局](../src/stations/index.ts)から対象局だけを動的に読み込み（`getStation`）、`stations` と `services` は全局を読み込む（`listStations`）。

- **録画**では指定されたファイルを直接開く。
- **生放送**では複合 ID（`ネットワーク ID × 100000 + サービス ID`）を使い、`/api/services/{id}/stream?decode=1` へ接続する。

<details>
<summary>HTTP 404 のときにサービスを再検索する条件</summary>

複合 ID を明示していない場合だけ、同じ期限内に `/api/services` でネットワーク ID とサービス ID の組を照合する。

| 一致したサービス | 処理 |
| --- | --- |
| 別の ID が 1 件 | その ID に切り替える |
| 該当なし、または元と同じ ID だけ | `SERVICE_NOT_FOUND` |
| 複数 | `AMBIGUOUS_SERVICE` |

</details>

### 2. 必要なモジュールを集める

放送では同じデータを周期的に繰り返し送る。この仕組みを **データカルーセル** と呼ぶ。CLI は次の手順で必要なデータだけを集める。

1. [実行制御](../src/core/runner.ts)が全トピックの必須モジュール（`requiredModules`）と任意モジュール（`optionalModules`）を集め、コンポーネントタグとモジュール ID の組で重複を除く。
2. [CarouselCollector](../src/arib/carousel.ts) が対象サービスの PAT・PMT からデータ放送の PID を特定する。
3. DSM-CC のブロックから対象モジュールを組み立て、全トピックの `isComplete` が真になったら収集を終える。録画の末尾や次の送出周期は待たない。

### 3. 入力を閉じる

`--timeout` は入力を開いてから全トピックの収集が終わるまでの共通期限である。既定値は各トピックの `defaultTimeoutMs` の最大値で、入力の終了処理と復号は期限に含まない。

| 収集が終わる条件 | 次の処理 |
| --- | --- |
| 全トピックのデータがそろった | 入力を閉じて復号へ進む |
| そろう前に入力が終わった | `REQUIRED_MODULES_MISSING`（終了コード 5） |
| 期限を超えた | `TIMEOUT`（終了コード 4） |

収集時のエラーには不足した必須モジュールを `details.missing` に含める。接続段階でのタイムアウトでは含まれないことがある。

成功・失敗・中断のいずれの場合でも、収集処理の `finally` でタイマーを解除し、処理を中断して `await input.close()` を呼ぶ。生放送入力（[MirakurunInput](../src/input/mirakurun.ts)）は HTTP ストリームをキャンセルし、受信サーバーがチューナーを解放できるようにする。ほかの利用者によるチューナーの使用状態は制御しない。

### 4. 局ごとの表を復号する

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

### パケットとモジュール

- **TS の連続性**: PID ごとにペイロードを持つパケットの連続性カウンターを検査する。重複パケットは読み飛ばし、不連続やエラーを検出した場合はその PID のセクション組み立てをやり直す。
- **DSM-CC の世代と長さ**: モジュール情報を伝える DII とデータを運ぶ DDB を、PID・ダウンロード ID・モジュール ID で対応付ける。DII のダウンロード ID の上位 4 ビット（データイベント ID）が変わったら、その PID の完成済み・収集中のモジュールと再試行情報を破棄し、予約容量を解放する。同じ世代の異なるダウンロード ID は併存できる。バージョンが異なるブロックや、最終ブロックの残りサイズを考慮した期待長と一致しないブロックは破棄する。

### 表の行数と値の整合性

- **BTB の行数**: 短い行が大量に並ぶ場合のメモリ消費を抑えるため、1 表の上限を 16,384 行とし、超過した行の配列を作る前にエラーを返す。[NHK の市区町村表](specs/nhk-g-tokyo.md)の 1,939 行や [TOKYO MX の銘柄表](specs/tokyo-mx.md)の 4 市場合計 4,286 行に対して余裕を持たせた。
- **NHK の防災情報**: `city-keiho26.btb` の同一地域で警報・注意報の値が異なる場合や、`eq-condition.btb` の同一キーで地震・津波の条件が異なる場合は `INVALID_BTB` とする。同じ値の重複は許容する。
- **BTB の行境界**: 両局のデコーダーはバイナリ表パーサー（[BinaryTable](../src/arib/binary-table.ts)）へ `strictRowLength: true` を渡す。宣言された行長を超える読み取りに加え、全列を読み終えても行末に余分なバイトが残る場合もエラーとする。放送側の列追加を見落としたまま古い定義で読み続ける事故を防ぐためである。

### 地域・文字・スクリプト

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
