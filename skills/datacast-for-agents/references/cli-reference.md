# CLI リファレンス

以下はコンテナのイメージ名、`scripts/datacast.sh` または `node dist/cli/index.js` の後ろに渡す引数。成功時は標準出力に JSON を1件出力する。以下のフィールド一覧では `?` は省略可能、`[]` は配列を表す。

## 取得範囲を選ぶ例

- 全国の主要見出しを最大 5 件読む場合は `fetch nhk-g-tokyo news --headlines-only --limit 5`。地域の記事を本文付きで先頭から 2 件まで読む場合は `fetch nhk-g-tokyo news --scope local --region kanto --limit 2`。
- 銘柄を指定する場合は `fetch tokyo-mx stocks --code 00X1`（架空のコード）。全体の分析には下記の各トピックの `--all` や絞り込み条件を確認する。

件数や銘柄の指定は CLI の出力を絞る。放送内容の転載・再配信・商用利用や外部 AI への送信については、事前に権利や利用条件を確認する。

## コマンドと共通オプション

- `stations` は入力不要。配列の各要素に `id, name, defaultServiceId, acceptedServiceIds[], networkId, remoteControlKeyId, topics[]` がある。各トピックは `id, description, options[], defaultTimeoutMs` を持つ。待ち時間はここではミリ秒。
- `services [--config PATH | --no-config] [--mirakurun URL] [--timeout 秒]` は接続先のサービス一覧を取得する。既定は5秒。接続先の URL がなければ終了コード2。配列の各要素はサーバーが返す `id, serviceId, networkId, name, channel, transportStreamId?` などに `matchedStationId` を追加したもの。channel は `type, channel, name?` を含む。ネットワークとサービスの組が未対応なら matchedStationId は null。
- `fetch <station> <topic[,topic...]> [入力・受信オプション] [トピック別オプション]` は同一局の1件以上のトピックを1回の入力で取得する。空白を入れずカンマで区切り、空要素・重複は不可。少なくとも1件が対応するオプションのみ指定でき、対応する全トピックに同じ値が渡る。例えば `stocks,rankings --limit 3` の上限は個別株だけに適用される。NHK の全国ニュース（既定の `--scope national`）は `--region` を無視する。`news,weather --region 13101` では天気だけに地域指定が適用される。`--scope local` または `all` で地域ニュースと天気・防災情報をまとめて取得する場合、共通の地域指定が使えなければ別々に実行する。
- `--pretty` で成功時の JSON を2スペースで字下げする。`--help` / `-h` は `usage[], environment, stations[]`、`--version` / `-v` は `version` を持つオブジェクトを返す。
- 値は `--名前 値` または `--名前=値` で渡す。空文字・空白のみの値は不可。繰り返せるのは `--code` のみ。整数は10進数で JavaScript の安全な整数の範囲内とする。

- `--limit N` は全対応トピックで1以上の整数。`--all` を併用しても明示した件数が優先される。

|station|networkId|既定の serviceId|指定可能な serviceId|リモコンキー|
|---|---:|---:|---|---:|
|nhk-g-tokyo|32736|1024|1024, 1025|1|
|tokyo-mx|32391|23608|23608, 23609, 23610|9|

### services と fetch の設定ファイル

CLI は TOML を読み取るだけで、作成・更新しない。`--config PATH`、環境変数 `DATACAST_CONFIG`、既定パスの順に1つ選ぶ。既定パスは `~/.config/datacast-for-agents/config.toml`。`XDG_CONFIG_HOME` があれば `$XDG_CONFIG_HOME/datacast-for-agents/config.toml` を使う。既定ファイルがない場合は設定なしで続行する。`--no-config` はファイルの読み込みを省くが、接続先の環境変数は有効。`stations`、ヘルプ、バージョン表示は設定を読まない。

```toml
[mirakurun]
url = "http://mirakurun.example:40772"
priority = 0

[defaults]
postal_code = "100-0001"
```

すべて任意。未知のキーは不可。優先順位は CLI 引数、環境変数、設定ファイル、組み込みの既定値の順。

- `mirakurun.url` は HTTP(S) の文字列。`--mirakurun`、`DATACAST_MIRAKURUN_URL` の順で設定より優先する。URL に組み込みの既定値はない。
- `mirakurun.priority` は安全な整数。`fetch` の生放送で使い、`--priority` で上書きできる。
- `defaults.postal_code` は郵便番号の文字列。代わりに `region = "千代田区"` のような空でない文字列を指定できる。両方の設定は不可。CLI で `--region` と `--postal-code` のどちらも指定しなかった場合のみ、録画を含めて NHK の `weather` と `disaster` に適用する。同時に指定した `news` や `traffic` の地域は変わらない。

`scripts/datacast.sh` はホストで設定を探し、選んだファイルだけを `/config/config.toml:ro` にマウントする。明示した `--config` のパスはコンテナ内のパスに置き換え、自動選択時はコンテナの `DATACAST_CONFIG` で渡す。`--no-config` ならマウントしない。`--ts` は別途 `/input/stream.ts:ro` にマウントする。Docker を直接呼ぶ場合、マウントとコンテナ内のパス指定は呼び出し側で行う。

### 同じホストの mirakc に接続する

通常のコンテナ内の `localhost` / `127.0.0.1` はコンテナ自身を指す。ホストの LAN 側の IP アドレス、または macOS / Windows の Docker Desktop では `host.docker.internal` を使い、mirakc の待ち受けアドレスを確認する。Linux で Docker を直接使う場合はイメージ名の前に `--add-host=host.docker.internal:host-gateway` を付けて同じホスト名を使うか、`--network host` で `localhost` を使う。

コンテナの起動時間を省く場合は Node.js 24 以上でリポジトリのルートから `npm ci && npm run build` を実行し、以後は `node dist/cli/index.js services` などを直接実行する。設定や録画にはホストのパスを指定する。

### fetch の入力・受信オプション

|引数|動作|
|---|---|
|`--mirakurun URL`|HTTP(S) のベース URL。末尾の /api は省略可。リダイレクトは追わない。省略時は環境変数、設定ファイルの順に参照する。|
|`--ts PATH`|録画を使う。環境変数や設定ファイルの URL より優先し、明示的な --mirakurun との併用は不可。ヘルパーではホストのパス、Docker を直接使う場合はコンテナ内のパスを渡す。|
|`--service-id N`|上表の値、または networkId × 100000 + serviceId。65535を超える値は複合 ID として検証する。|
|`--priority N`|生放送のストリーム要求に X-Mirakurun-Priority を付ける。負数も可（例 `--priority=-1`）。設定ファイルにも指定がなければヘッダーなし。|
|`--timeout 秒`|services でも使用可。小数可。ミリ秒に四捨五入して1〜2147483647。fetch は直接接続し、自動計算した複合 ID で HTTP 404 が返った場合だけサービス一覧を調べ、別の ID が見つかればその ID に切り替える。接続から全トピックの収集まで共通の期限で、既定は選択したトピックの最長の待ち時間。入力の終了処理と復号は含まない。|
|`--verbose`|成功時に標準エラーへ `level, message, details` を出力する。details は応答の meta と同じ内容。エラーは指定によらず標準エラーに出力する。|

チューナーが1台なら生放送の `fetch` は順番に実行する。実行間でロックや待ち行列を共有しない。短時間の競合でストリームの接続要求が HTTP 503（`TUNER_BUSY`）になると、0.5秒、1秒、以降2秒ずつ待って自動再試行する。`--timeout` の期限は延長せず、残り時間が次の待ち時間以下なら `TUNER_BUSY` を返す。`services` は自動再試行しない。

### fetch の応答

次の項目は単一・複数指定で共通。

|フィールド|内容|
|---|---|
|schemaVersion|文字列 `"1"`|
|station|`id, name, networkId, serviceId`。serviceId は複合 ID の下位にあるサービス番号。|
|fetchedAt|収集後の UTC 時刻（ISO 8601）|
|broadcastTime|TS の TOT から得た日本時間。取得できなければ null。|
|meta|`source`（mirakurun または ts-file）、`elapsedMs`、`modulesUsed[]`。各モジュールに `componentTag, moduleId, version` がある。|

モジュールは componentTag と moduleId の組で重複を除く。例えば `indices,fx` の場合は moduleId 4096 が1件。共通項目に加えて、指定数に応じて次のどちらかが入る。

|指定|追加される項目|記事配列の参照例|
|---|---|---|
|単一（`news`）|`topic`（文字列）、`data`、`publishedAt`|`data.articles`（NHK）|
|複数（`news,weather`）|`topics`（指定順の文字列配列）、`results`（各トピック名をキーにした `{ data, publishedAt }` の対応表）|`results.news.data.articles`（NHK）|

複数指定ではトップレベルに `topic`、`data`、`publishedAt` はない。いずれかが失敗すると部分結果は返さない。以下は各トピックの `data` の内容。トピックの `publishedAt` は NHK ニュースの一部を除いて null。

## nhk-g-tokyo

### news（20秒）

`--scope national|local|all` の既定は national。地域記事には local または all を指定する。`--region` は地域記事の選択に使う。省略すると地域記事の対象は全地域。次の ID、対応する日本語名、または「首都圏ニュース」「茨城のニュース」などの放送上の名称を指定できる。

|ID|kanto|ibaraki|tochigi|gunma|saitama|chiba|kanagawa|
|---|---|---|---|---|---|---|---|
|地域|首都圏|茨城|栃木|群馬|埼玉|千葉|神奈川|

`--headlines-only` は本文を省く。national での指定時は主要見出し専用の表を使う。本文付きは全国を先に並べて合計10件が既定。`--all` または `--headlines-only` でこの上限を外す。`--scope all` は対象範囲だけを変える。`--limit N` は選択した表の合計件数を制限する。地域記事は各地域最大7件。

- data は `scope, totalAvailable, truncated, articles[], regionUpdatedAt`。totalAvailable は選択した表の件数制限前の有効記事数、truncated は返した記事がそれより少ない場合に true。regionUpdatedAt は地域 ID から更新日時への対応表。
- 記事は `scope, region?, regionName?, id, title, updatedLabel, publishedAt, isTop, pageCount?, body?`。地域名と地域 ID は地域記事のみ。主要見出し専用の表では id、updatedLabel、記事の publishedAt は null。地域記事は見出しのみでも pageCount を含む。
- トピックの publishedAt は national の主要見出しなら表の日時、local / all なら対象地域の最新更新日時、通常の national なら null。記事ごとの日時と区別する。

### weather と disaster の郵便番号

`fetch nhk-g-tokyo weather,disaster --postal-code 100-0001` のように指定する。半角数字7桁で、先頭のゼロを保つ。`--postal-code 1000001` も可。`--region 100-0001` は同じ意味だが、ハイフンのない `--region` の数字は地域コードとして扱う。放送の郵便番号表に一致しない場合、別の地域には切り替えない。

全国の気象警報・注意報を取得するには `fetch nhk-g-tokyo disaster --all-regions` を使う。`fetch nhk-g-tokyo weather,disaster --all-regions` では `warnings` だけ地域の絞り込みを外し、`weather` の `[defaults]` と接続先の `mirakurun.url` を引き続き使う。`weather` 単独では指定できない。

### weather（25秒）

地域の指定も設定もない場合は千代田区（市区町村コード 13101）。`--region` には市区町村名、都道府県名、予報区名、管轄名、市区町村・地点・予報区の数値コードを指定できる。部分一致などで候補が複数あるときは最初の該当地点が選ばれるため location を確認する。`--no-amedas` と `--no-wind-wave` はそれぞれ観測と風・波を省く。

- `location` は `cityCode, prefecture, city, pinpointCode, areaCode, warningCode, areaName`。
- `hourlyIssued, threeHourlyIssued, weeklyIssued` は各予報の発表時点を示す `day, hour, minute, at`。
- `hourly[]`（1時間刻み15枠）と `threeHourly[]`（3時間刻み8枠）は `day, hour, time, weatherCode, weather, temperatureC, precipitationMm, windDirectionCode, windDirection, windSpeedMs`。降水量は mm、風速は m/s。
- `weekly[]`（6日分）は `day, weekday, weekdayLabel, date, holidayFlag, holidayLabel, weatherCode, weather, minTemperatureC, maxTemperatureC`。
- `amedas?` は `observedLabel, precipitation1hMm, precipitation3hMm, precipitation24hMm, temperatureC, windDirectionCode, windDirection, windSpeedMs, sunshineMinutes, minTemperatureC, maxTemperatureC, secondWindDirectionCode, secondWindDirection, secondWindSpeedMs, snowDepthCm`。第2の風の集計条件は未確認。
- `windWave?` は `day, hour, at, days[]`。2日分の各要素に `windDirectionCodes[], windDirections[], windStrengthCodes[], windStrengths[], waveHeightM` がある。波高は有効な2枠のうち大きい方。欠測値や不明な天気の名称は null になり得る。

`weather` の `publishedAt` は null。各予報と風・波の `at` は発表日時、各枠の `time` は予報対象の日時（ともに `YYYY-MM-DDTHH:mm+09:00`）、週間の `date` は予報対象日（`YYYY-MM-DD`）。市況の `asOf` はその値の基準時刻を示す。

これらの予報日時は TOT の `broadcastTime` を基準に月・年を補う。日付を一意に決められなければ null。必要なモジュールが先にそろい TOT の受信前に終了すると、`broadcastTime` と予報の `at`、`time`、`date` はすべて null になる。録画でも `fetchedAt` は CLI の実行時点なので、そこから日付を推測しない。

予報とアメダスの風向は1（北北東）から時計回りに16（北）までの16方位。風・波の windDirections はそのうち偶数のみ。windStrengths は0「～10m/s」、4「10m/s～」、5「15m/s～」。未確認のコードに対応するラベルは null。weekdayLabel は0（日）〜6（土）、holidayLabel は0「通常表示」、1「日曜・祝日表示」。1だけで祝日とは判定できない。

### disaster（25秒）

`--postal-code` と `--region` は warnings のみを絞る。`--region` は都道府県と市区町村を連結した名称や予報区名の部分一致、市区町村・予報区・警報地域の数値コードに対応する。地域の指定も設定もなければ全対象。`--include-inactive` は警報のない自治体や区分0の広域情報、地震の第一報、活動レベルで除外される火山情報も表示対象にする。

各項目の status は active / none / unknown。コードに対応する名称やレベルが不明なら null になり得る。

- `warnings` は `status, municipalities[], summaries[]`。自治体は `cityCode, prefecture, city, pinpointCode, areaCode, warningCode, status, alerts[]`。警報・注意報は `type, code, level`。広域情報は `zone, areaCode, code, level, text`。
- `earthquake` は `status, latest, maxShindo, firstReport[], history[], recent[], strongest[]`。latest と maxShindo は文字列または null。status は指定時間内の地震の有無。第一報と履歴は文字列配列。recent と strongest の各要素は `group, timeId, maxShindo, maxShindoLabel, summary, intensities[]`。各震度情報は `code, shindo, areaCode, text`。震度コードの数値をそのまま震度として読まない。
- `tsunami` は `status, forecasts[], flags`。予報は `code, level, text`。flags は「津波|」で始まる条件名と値の対応表。観測情報だけでも active になり得るため、警報の有無は予報とフラグを確認する。
- `volcano` は `status, reports[]`。各報告は `group, type, level, name, announcement, date, label, text`。通常はレベル2〜5を収録する。
- `evacuation` は `status, orders[], shelters[]`。発令情報は `moduleId, areaCode, code, type, auxiliary, district, households, people, time, flag`。世帯数と人数は文字列で、区分コードは警戒レベルに直結しない。避難所は `moduleId, areaCode, code, fields[], time, flag`。避難情報のモジュールは収集完了の必須条件に含まれず、未受信で unknown になり得る。

### traffic（25秒）

東京・関東の道路が対象。`--region` はエリア名の部分一致またはエリア ID、`--route` は路線名の部分一致または路線 ID。併用時は両方を満たす路線を返す。省略時は全路線。`--include-forecast` で渋滞予測を加える。

- `time, overview[], alert, routes[], forecast?`（forecast は配列）。alert は `active, text`。時刻・概況・注意情報は路線指定で絞られない。
- 各路線は `id, name, regions[], lines[]`。各行は `id, directionCode, direction, display, code, status, text`。code 0〜3 は順に text、no_restrictions、no_congestion、blank。0以外で text は null。
- 予測は `searchId, route, day, weekday, weekdayFlag, directionCode, direction, location, timeRange, peak, length, notes`。searchId は現況の路線 ID と別体系。

## tokyo-mx

市況の asOf は放送上の日時文字列。空欄やハイフンだけなら null。`stocks`、`indices`、`fx`、`rankings` で `--include-raw` を指定すると、末尾が Raw の項目（為替は raw）に放送の文字列が入る。通常は省略されるが、為替の分割に失敗した場合は常に raw が残る。数値の欠損は null。TOKYO MX の各トピックの publishedAt は null。

### stocks（35秒）

- `--code` は英数字4〜5文字。カンマ区切りと複数指定が可能。入力は前後の空白を除いて大文字にする。先頭のゼロを保持する。
- `--market prime|standard|growth|etf` は順に市場コード 7、8、9、10。出力の market は順に prime、standard、growth、etf_reit。
- `--query` は銘柄コードの前方一致、銘柄名・業種の部分一致。大文字小文字を区別しない。フィルター同士は AND。
- `--limit N` は1以上。既定は50件。`--all` またはコード指定時は既定の上限を外す。明示した limit と絞り込みは有効。
- data は `totalAvailable, totalMatched, truncated, delayNotice, notFoundCodes?, items[]`。順に全件数、上限適用前の該当数、切り詰めの有無、約15分遅れの案内、コード指定時に全市場で見つからなかったコード、結果。絞り込みで除外された銘柄は未収録とは限らない。
- 各銘柄は `code, name, market, marketCode, sector, asOf, price, priceRaw?, change, changeRaw?, volume, volumeRaw?, open, openRaw?, high, highRaw?, low, lowRaw?`。

### indices（25秒）

`items[]` に `id, name, value, valueRaw?, change, changeRaw?, asOf`。id は nikkei225、topix、nikkei225_futures。先物の限月は不明。

### fx（25秒）

`items[]` に `pair, lower, upper, raw?, asOf`。pair は USD/JPY、EUR/JPY。2値を分離できない場合は lower と upper が null になり、raw に文字列が残る。売買の別は不明。

### rankings（35秒）

`--type volume|value|gainers|losers|sectors|all` の既定は all。`rankings[]` の各要素は `type, unit, items[]`。

- 銘柄別は各10件で `rank, code, name, price, priceRaw?, change, changeRaw?, metric, metricRaw?, asOf`。volume は売買高（shares）、value は売買代金（yen、千円換算なし）、gainers と losers は値上がり率・値下がり率（percent）。符号を保つ。
- sectors は33業種。code と name の代わりに sector を持ち、price は業種別指数、metric は騰落率（percent）。

### news（60秒）

`--limit N` は1以上で、既定は全件。`provider` は Kyodo News、`total` は上限適用前の件数。`items[]` は0始まりの `index` と `headline` のみ。記事ごとの配信時刻や本文は含まれない。

## エラーと終了コード

CLI の失敗時は標準エラーに `{"error":{"code":"…","message":"…","exitCode":2}}` の形式で出力する。error に details が付く場合がある。ヘルパーの事前検査や Docker 自体の診断は JSON とは限らない。例えばヘルパーが設定ファイルを読めない場合、CLI の起動前に終了コード3で停止する。

|終了コード|error.code|原因|
|---|---|---|
|2|`INVALID_POSTAL_CODE`|`--postal-code` の形式が不正、または放送の表に一致する地域がない。|
|2|`INVALID_CONFIG`|TOML の構文、キー、型、値の誤り。郵便番号の書式違反や地域の二重設定も含む。|
|2|`CONFLICTING_OPTIONS`|`--config` と `--no-config`、`--region`・`--postal-code`・`--all-regions` のうち複数、または `--ts` と `--mirakurun` を併用した。|
|3|`CONFIG_NOT_FOUND`|`--config` または `DATACAST_CONFIG` で指定したファイルが見つからない。|
|3|`CONFIG_READ_ERROR`|設定のパスが通常ファイルでない、または読み取れない。|

|値|分類|対処|
|---|---|---|
|0|OK|標準出力を解析する。|
|1|GENERAL_ERROR|INTERRUPTED、UNEXPECTED_ERROR など。原因を報告する。|
|2|USAGE_ERROR|未対応の引数、入力指定の不足、地域やサービス ID の誤りを修正する。|
|3|INPUT_ERROR|TUNER_BUSY（HTTP 503）は空きを待つ。SERVICE_NOT_FOUND は services を確認。接続失敗や FILE_READ_ERROR は URL、ファイル、読み取り権限を確認する。|
|4|TIMEOUT|待ち時間を延ばす。収集時は details.missing に不足モジュールが示されることがある。|
|5|DATA_FORMAT_ERROR|REQUIRED_MODULES_MISSING は必要なデータが揃う前に入力が終了した状態。対象局と収録範囲を確認する。表の形式や行数の不一致ではエラーを明示し、解釈を中止する。|
