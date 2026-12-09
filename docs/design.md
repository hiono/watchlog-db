# watchlog-db 設計

状態: Phase 1の最小Worker APIを実装。最終回候補の取り込みと候補一覧に対応。

対象範囲: まずDBを確定する。クライアントはoperatorとingest client。閲覧画面はviewerとし、専用viewerは作らない。

このリポジトリには視聴データ、認証情報、その他の秘密情報を含めない。

## 1. 目的

複数の配信サービスに分散する視聴状態、最終回候補、公式サイトURL、確認済み全話数、登録状態を、配信終了後も残る形で一元管理する。

解きたい問題:

- 配信元に最終回フラグや予定総話数が無い。
- シリーズ内最大話数が100%でも、放送中シリーズの最新話と最終回を区別できない。
- 一度調べた全話数を、次回また調べ直している。
- 配信元の配信が終わると、作品・エピソードの痕跡が消える。
- 外部リストへの登録漏れを機械的に検出したい。
- 将来的には、見たい／視聴中／見た、再視聴、発見キーワードまで含む視聴記録帳へ育てたい。

## 2. 基本方針

### 2.1 正本と役割分担

D1を正本にし、viewerは閲覧用の投影先にする。

- D1: 作品、版・シーズン、エピソード、視聴イベント、最終回判定、登録状態の正本。
- ingest client: 配信元で観測した事実を送る書き込み専用クライアント。最終回判定や手動修正はしない。
- operator: 照会、全話数確定、最終回判定、重複統合、viewerへの投影を行うクライアント。
- viewer: viewer。D1から生成・更新される表示先で、正本にはしない。
- 既存の外部リスト: 初期データの取り込み元として扱う。

手作業の二重入力はしない。viewer側で直接編集した内容は、明示的な取り込み処理を通さない限りD1へ戻さず、次回投影で上書きされる前提にする。

### 2.2 正規化の軸: 正典モデルと配信元モデルを分ける

複数の配信サービスを同じDBに入れるため、中心モデルは特定サービスの画面・API構造に寄せない。

分けるのは次の2層。

1. 正典モデル: サービスに依存しない作品・シーズン・版・各話・視聴状態。
2. 配信元モデル: 各サービスでどう表示され、どこで見られ、どのIDで観測されたか。

全話数は作品そのものではなく、版に付く。

例:

- 韓国原版は全16話でも、日本放送版は分割されて全24話になる。
- 同じ作品でも、地上波版、BS版、配信版で話数や編集が違う。
- シーズンごとに全話数が違う。
- 同じ版が複数の配信サービスの複数に載ることもある。
- 配信終了日、お気に入り、後で見る、進捗率は配信元ごとに違う。

したがって、`releases` にプラットフォームや配信終了日を持たせない。版は正典側、掲載・配信可否・外部ID・観測値は配信元側に置く。

正規化しすぎもしない。人物、ジャンル、制作会社などを最初から細かく分けるより、同一作品の同定、版の違い、配信可否、視聴進捗を正しく分けることを優先する。配信元固有の細部は、共通項目へ昇格させるまではJSON拡張項目に置く。

### 2.3 観測と判定を分ける

配信元から見えた事実と、こちらで下した判定を混ぜない。

- 観測: 第21話が存在した、100%だった、配信終了日時、説明文に最終回言及があった。
- 判定: 最終回確定、最終回ではない、未確定、要調査。
- 根拠: タイトル明記、公式サイト、次話出現、全話数との一致など。

判定が後から覆っても、観測履歴は残る。

### 2.4 送るデータを最小化する

ingest clientからWorkerへ送るのは、作品ID、タイトル、話数、進捗、完了状態、日時、公式URLなど、視聴管理に必要なものだけ。

送らないもの:

- `セッションID`
- Cookie
- 配信元の認証情報
- ブラウザ履歴
- 説明文全文。必要な場合は最終回言及の短いスニペットとハッシュだけを保存する。

## 3. 全体構成

```text
配信元ページ
  └─ ingest client
       ├─ 候補列挙
       ├─ 進捗取得
       └─ 候補メタ情報取得
              │
              │ HTTPS + 専用トークン
              ▼
Cloudflare Worker API
  ├─ 認証・入力検証・冪等化
  ├─ 差分判定
  └─ D1へ保存
              │
              ▼
Cloudflare D1
  ├─ 作品・版・エピソード
  ├─ 視聴イベント
  ├─ 最終回判定キュー
  └─ 登録状態

operator
  ├─ 最終回候補の照合
  ├─ 全話数・公式URLの確定
  ├─ 重複統合・手動修正
  └─ viewerへの投影、エクスポート

viewer
  └─ 作品・版・視聴状態を閲覧する
```

Cloudflare D1はSQLite互換で、個人規模の視聴データには無料枠でも十分な容量と読み書き回数がある。

実装・運用ツールはCloudflare CLI（`cf`）を第一候補とし、実装開始時に導入方法と認証方法を決める。

### 3.1 スキーマバージョン

バージョンは混同しないよう、用途ごとに分ける。

| 名前 | 初期値 | 意味 |
|---|---:|---|
| `schema_name` | `watchlog-db` | DBスキーマの識別名 |
| `db_schema_version` | `3` | D1の物理スキーマ版数。整数で単調増加 |
| `api_version` | `v1` | Worker APIの版数 |
| `payload_version` | `1` | ingest client／operatorが送るJSON形式の版数 |
| `client_version` | 例: `4.16.0` | 送信元クライアントの版数 |

DB内には次を持つ。

- `db_meta`: `schema_name`、`db_schema_version`、作成日時、環境名などを保持する。
- `schema_migrations`: 適用済みマイグレーションの版数、名前、適用日時、SHA-256チェックサムを保持する。

マイグレーション規則:

- ファイル名は `0001_initial.sql`、`0002_...sql` のように連番にする。
- 適用済みマイグレーションは編集しない。修正は次の番号で追加する。
- 原則として前方互換の追加変更にする。列削除・意味変更は、旧クライアントが止まったことを確認してから行う。
- Workerは対応していない `payload_version` を受けたら、部分書き込みせずにエラーで返す。
- `ingest_runs` には `db_schema_version`、`payload_version`、`client_name`、`client_version` を記録する。
- エクスポートには `schema_name`、`db_schema_version`、`exported_at` を含める。

### 3.2 物理設計の共通規則

- 主キーはTEXTのULID系IDとし、接頭辞で種類が分かる形にする。例: `wrk_...`、`rel_...`、`ep_...`。
- 外部IDは正典側の主キーにせず、`provider_titles` / `provider_episodes` に置く。
- 日時はUTCのISO 8601文字列で保存する。視聴日など日付だけの値は、日本時間の日付として `YYYY-MM-DD` で保存する。
- 真偽値はINTEGERの `0` / `1` とし、CHECK制約を付ける。
- JSONはTEXTで保存し、`json_valid` 相当の検証を行う。
- 状態値はCHECK制約で列挙し、未知の値を勝手に入れない。
- 削除は原則として物理削除せず、`archived_at` で無効化する。
- 重複統合では、消えた側のIDから残る側への対応を残し、外部IDや履歴を付け替える。
- 手動修正対象の行には `row_version` を持ち、古い読み取りに基づく上書きを防ぐ。
- `created_by` / `updated_by` には `operator`、`ingest_client`、`import`、`system` のいずれかを記録する。

## 4. データモデル

### 4.1 正典モデル

#### `works`

作品そのもの。配信サービスには依存しない。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `media_type` | `series` / `movie` / `special` / `other` |
| `canonical_title` | 代表タイトル |
| `normalized_title` | 検索・重複判定用の正規化タイトル |
| `original_title` | 原題 |
| `first_release_year` | 初公開・初放送年 |
| `notes` | メモ |
| `created_at`, `updated_at` | 作成・更新日時 |

#### `seasons`

シリーズのシーズン。映画や単発作品では作らない。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `work_id` | 作品ID |
| `season_no` | シーズン番号。不明・番外編ではNULL可 |
| `label` | 例: Season 2、完結編 |
| `release_year` | 公開・放送年 |

#### `editions`

版。話数の数え方や編集が違う単位。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `work_id` | 作品ID |
| `season_id` | シーズンID。映画・単発ではNULL |
| `label` | 例: 原版、日本放送版、BSフジ放送版、劇場版 |
| `edition_kind` | `original` / `broadcast` / `streaming` / `theatrical` / `other` |
| `total_episodes` | 確認済み全話数。映画ではNULL |
| `total_status` | `unknown` / `planned` / `confirmed` |
| `official_url` | 公式サイトURL |
| `total_source_url` | 全話数の根拠URL |
| `total_verified_at` | 全話数を確認した日時 |
| `total_note` | 例: 日本語字幕版・全24話 |

旧案の `releases` はこの `editions` に置き換える。プラットフォーム、放送局の掲載状態、配信終了日はここに置かない。

#### `episodes`

正典側の各話。配信元のエピソード行とは分ける。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `edition_id` | 版ID |
| `episode_no` | その版での話数。取れない場合はNULL |
| `episode_label` | 例: 最終話、前編、後編、第0話 |
| `title` | 代表エピソードタイトル |
| `air_date` | 初放送・初公開日 |
| `runtime_seconds` | 本編尺 |
| `is_final` | 最終回として確定しているか。未確定はNULL |
| `final_evidence_json` | 最終回判定の根拠 |

配信元の `index_no`、配信終了日時、外部エピソードIDはここに入れない。

#### `work_aliases`

表記揺れ、原題、放送枠名付きタイトル、配信元表示タイトルなどを保持する。言語、情報源、優先度を持たせる。

### 4.2 配信元モデル

#### `providers`

配信・記録元。将来サービスを足してもスキーマ変更が要らないよう、列挙制約ではなく表にする。

初期行の例:

- `streaming`
- `recorder`
- `import`
- `manual`

| カラム | 内容 |
|---|---|
| `code` | 主キー。例: `streaming` |
| `name` | 表示名 |
| `provider_kind` | `streaming` / `broadcast` / `recorder` / `import` / `manual` |
| `is_active` | 現在利用中か |

#### `provider_titles`

配信元に載っている作品・シーズン・映画の掲載単位。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `provider_code` | 配信元 |
| `external_id` | 配信元ID。例: 配信元の `sr...` |
| `external_url` | 配信元ページURL |
| `display_title` | 配信元での表示タイトル |
| `work_id` | 対応する正典作品。未同定ならNULL |
| `season_id` | 対応するシーズン。未同定ならNULL |
| `edition_id` | 対応する版。未同定ならNULL |
| `match_status` | `unmatched` / `candidate` / `matched` / `rejected` |
| `availability_status` | `available` / `unavailable` / `unknown` |
| `access_kind` | `free` / `subscription` / `rental` / `purchase` / `broadcast` / `unknown` |
| `available_from`, `available_until` | 配信期間 |
| `first_seen_at`, `last_seen_at` | 初回・最終観測日時 |
| `provider_metadata_json` | 配信元固有項目 |

同じ版が複数サービスに載れば、`provider_titles` が複数行になる。

#### `provider_episodes`

配信元に載っている各話・クリップ・予告などの掲載単位。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `provider_title_id` | 配信元掲載作品ID |
| `external_id` | 配信元エピソードID。例: 配信元の `ep...` |
| `external_url` | 配信元ページURL |
| `display_title` | 配信元での表示タイトル |
| `provider_episode_no` | 配信元表示から取れた話数 |
| `provider_index` | 配信元内部の並び順・index。配信元の `index_no` はここ |
| `content_kind` | `main` / `special` / `clip` / `trailer` / `digest` / `other` |
| `episode_id` | 対応する正典エピソード。未同定・クリップ等ではNULL |
| `match_status` | `unmatched` / `candidate` / `matched` / `rejected` |
| `duration_seconds` | 配信元での尺 |
| `available_from`, `available_until` | 配信期間。配信元の終了日時はここ |
| `first_seen_at`, `last_seen_at`, `disappeared_at` | 観測・消失日時 |
| `description_hash` | 説明文の変更検出用 |
| `provider_metadata_json` | 配信元固有項目 |

クリップや予告を無理に正典エピソードへ結び付けない。未同定のまま残せることが重要。

#### `provider_observations`

配信元で観測した、利用者固有の状態。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `ingest_run_id` | 取り込み実行ID |
| `provider_title_id` | 対象掲載作品。エピソード観測ではNULL可 |
| `provider_episode_id` | 対象掲載エピソード。作品観測ではNULL可 |
| `is_favorite` | お気に入りか |
| `is_watchlisted` | 後で見る／ウォッチリストに入っているか |
| `position_seconds` | 再開位置 |
| `duration_seconds` | 観測時点の尺 |
| `progress_ratio` | 0〜1の進捗 |
| `is_completed` | 配信元が完了扱いか |
| `last_watched_at` | 配信元が示す最終視聴日時 |
| `observed_at` | 観測日時 |
| `provider_metadata_json` | 配信元固有項目 |

お気に入りや後で見るは配信元ごとの状態であり、正典側の「見たい／視聴中／見た」とは分ける。

### 4.3 視聴モデル

#### `viewing_cycles`

見たい／視聴中／見た／再視聴の単位。正典側に置く。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `work_id` | 作品ID |
| `season_id` | シーズンID。任意 |
| `edition_id` | 版ID。任意 |
| `cycle_no` | 1周目、2周目 |
| `status` | `want` / `watching` / `completed` / `paused` / `dropped` |
| `current_episode_no` | 何話まで見たか |
| `started_on` | 視聴開始日 |
| `completed_on` | 完走日 |
| `rating` | 評価。任意 |
| `notes` | メモ |

#### `viewing_events`

視聴状態の変化履歴。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `viewing_cycle_id` | 視聴サイクルID |
| `episode_id` | 正典エピソードID。作品単位ではNULL可 |
| `provider_episode_id` | 根拠となった配信元エピソード。手動記録ではNULL可 |
| `event_type` | `started` / `progress` / `completed` / `manual_completed` / `note` |
| `position_seconds` | 再開位置 |
| `progress_ratio` | 0〜1の進捗 |
| `occurred_at` | 視聴・観測日時 |
| `source_provider_code` | 根拠となった配信元 |
| `dedupe_key` | 二重登録防止キー |

同じ話を複数サービスで見ても、正典側の視聴イベントとして統合できる。根拠の配信元は残す。

### 4.4 最終回判定

#### `final_assessments`

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `edition_id` | 対象版 |
| `episode_id` | 対象正典エピソード。未同定候補ではNULL可 |
| `provider_episode_id` | 候補の根拠となった配信元エピソード |
| `status` | `explicit_final` / `max_completed` / `final_confirmed` / `not_final` / `needs_research` / `superseded` |
| `evidence_json` | 判定根拠 |
| `checked_at` | 最終確認日時 |
| `next_check_at` | 次回確認日時 |
| `resolved_at` | 判定確定日時 |
| `resolution_note` | 例: 全24話中第21話、次話放送予定あり |

最終回かどうかは正典側の性質。配信終了や次話出現は、その根拠として使う。

### 4.5 同定・取り込み・投影

#### `match_candidates`

配信元掲載と正典作品・版・エピソードの対応候補、根拠、判定状態を保持する。自動統合してよいか曖昧なものはここで止める。

#### `source_records`

再処理と障害調査のための取り込み元レコード。

| カラム | 内容 |
|---|---|
| `id` | 内部ID |
| `provider_code` | 配信元 |
| `external_id` | 外部ID |
| `record_kind` | `title` / `episode` / `observation` |
| `payload_hash` | 内容ハッシュ |
| `normalized_payload_json` | 共通形式へ変換済みの内容 |
| `fetched_at` | 取得日時 |
| `ingest_run_id` | 取り込み実行ID |

生レスポンス全文は原則保存しない。必要な場合だけ、保持期間を決めて保存する。

#### `registrations`

外部リストなど外部記録先への登録状態。

| カラム | 内容 |
|---|---|
| `work_id`, `season_id`, `edition_id` | 対象 |
| `destination` | `viewer` / `drama_list` / `movie_list` |
| `external_page_id` | 外部リストページIDまたはviewer行ID |
| `section` | `want` / `watching` / `watched` |
| `registered_on` | 登録日 |
| `sync_status` | `registered` / `missing` / `stale` / `ambiguous` |
| `last_checked_at` | 最終照合日時 |

#### `ingest_runs`

取り込み実行履歴。

| カラム | 内容 |
|---|---|
| `id` | 実行ID |
| `provider_code` | 対象配信元 |
| `run_kind` | `favorites` / `watchlist` / `history` / `final_candidates` / `import` |
| `completeness` | `full_snapshot` / `partial` |
| `started_at`, `finished_at` | 実行日時 |
| `received_count` | 受信件数 |
| `changed_count` | 変更件数 |
| `status` | `ok` / `error` |
| `error_summary` | エラー概要 |
| `db_schema_version` | 取り込み時点のDBスキーマ版数 |
| `payload_version` | 受信JSON形式の版数 |
| `client_name`, `client_version` | 送信元クライアントと版数 |
| `idempotency_key` | 再送時の二重取り込み防止キー |

消失判定は `full_snapshot` のときだけ行う。候補だけの部分取り込みで、見えなかったものを消えた扱いにしない。

#### `db_meta` / `schema_migrations`

スキーマ名、現在の `db_schema_version`、適用済みマイグレーションとチェックサムを保持する。

#### `clients`

クライアント台帳。秘密情報そのものは置かない。

| カラム | 内容 |
|---|---|
| `id` | クライアントID |
| `name` | `operator` / `ingest_client` |
| `role` | `ingest_only` / `operator` |
| `last_seen_version` | 最後に確認した版数 |
| `last_seen_at` | 最終接続日時 |
| `revoked_at` | 失効日時 |

#### `projection_state` / `outbox_events`

viewerへの投影状態を管理する。

| カラム | 内容 |
|---|---|
| `entity_type`, `entity_id` | 投影対象。原則として版・視聴サイクル単位 |
| `external_page_id` | viewerの行ID |
| `projected_hash` | 前回投影した内容のハッシュ |
| `sync_status` | `pending` / `synced` / `error` / `deleted` |
| `last_synced_at` | 最終投影日時 |
| `last_error` | 直近のエラー |

`outbox_events` には、D1更新後にviewerへ反映すべき変更を積み、失敗時に再試行できるようにする。

#### `audit_log`

手動修正、重複統合、全話数確定、判定変更、削除・アーカイブの履歴を残す。変更前後の要約、実行者、理由を記録する。

## 5. Worker API案

### 取り込み

取り込み口は配信元ごとに分けず、共通形式にする。配信元ごとの変換はクライアント側のアダプタが担う。

- `POST /v1/ingest/provider-snapshot`
  - `provider_code`、取り込み種別、完全スナップショットかどうか、掲載作品・掲載エピソード・観測値を受ける。
  - 例: 配信元のお気に入り、視聴履歴、ウォッチリスト。
  - `provider_titles` / `provider_episodes` / `provider_observations` をupsertし、正典側への同定は別処理にする。
  - 完全スナップショットで前回あって今回無いものは、即削除せず `disappeared_at` を付ける。

- `POST /v1/ingest/final-candidates`
  - 明記あり＋最大話数100%候補を受ける。根拠の配信元エピソードを付ける。
  - `final_assessments` に未確定候補として積む。

### 照会・判定

- `GET /v1/candidates/final?status=open`
  - 未確定の最終回候補を、公式URL・既知全話数・登録状態付きで返す。

- `POST /v1/editions/{id}/total-episodes`
  - 全話数、根拠URL、確認メモを登録する。

- `POST /v1/final-assessments/{id}/resolve`
  - 最終回確定／最終回ではない、を根拠付きで確定する。

- `GET /v1/works?query=...`
  - 作品検索。重複登録防止と断片特定に使う。

- `POST /v1/viewing-events`
  - 手動の視聴完了、再視聴、メモを記録する。

### 保全

- `GET /v1/export.json`
  - 全データをJSONで書き出す。
- `GET /v1/export.csv`
  - 作品・版・視聴状態をCSVで書き出す。

## 6. 最終回判定フロー

1. タイトル等に「最終回／最終話／完結編」が明記され、100%なら `explicit_final`。
2. シリーズ内最大話数が100%なら `max_completed` として保留。
3. 版の `total_episodes` が確認済みなら即照合する。
   - `episode_no = total_episodes`: 最終回確定。
   - `episode_no < total_episodes`: 最終回ではない。
4. 全話数未確認なら、公式URLを手がかりにoperatorが調査し、全話数と根拠をD1へ戻す。
5. 次話が出現したら、前回候補は `superseded` または `not_final` にする。
6. 次話が出ないまま配信一覧から消えたら、猶予期間後に `needs_research` へ上げる。
7. 最終回確定かつ外部リスト未登録なら、登録候補として出す。

説明文の最終回言及は補助根拠に留める。「次回最終回」を最終回確定にしない。

`index_no` は話数判定に使わない。実測でも、最終話なのに全話数と一致しない例や、日付のような大きな値が入る例がある。

## 7. 外部リストからの初期取り込み

対象:

- 既存の外部リスト
- Want to Watch / Watched
- 日付見出し、公式リンク、全N話表記

手順:

1. 外部リストページを取得し、作品名、リンク、全話数、日付、区分を抽出する。
2. タイトル正規化とリンクで重複候補を作る。
3. 一意に決まるものは自動登録する。
4. 同名作品、シーズン違い、再視聴、リンク欠落は曖昧キューへ回す。
5. 取り込み結果を件数とサンプルで確認してから正本化する。

過去記録には、作品と版を分けにくいものが混ざる。最初は `works` と暫定 `editions` に入れ、配信元掲載や公式情報と結び付いた時点で版を確定する。

### 7.1 viewer

閲覧用viewerは、原則として1行を1つの版・視聴サイクルに対応させる。エピソード単位の行は作らない。

推奨プロパティ:

- タイトル
- メディア種別
- 状態（見たい／視聴中／見た／保留／中止）
- 現在話数
- 全話数
- 公式URL
- 完走日
- 年
- 情報源
- D1 ID
- 最終同期日時

viewerはviewerなので、表示に必要な項目だけを持つ。判定根拠、観測履歴、説明文スニペットなどはD1側だけに置く。

## 8. 認証と安全策

- ingest client用と、operator用でトークンを分ける。
- トークンは権限を絞る。
  - ingest client: 取り込みのみ。
  - operator: 照会、判定、全話数登録。
  - 管理: エクスポート、削除、トークン失効。
- トークンはWorkerのSecretまたはハッシュ化して保存し、平文をD1に置かない。
- ingest client側のトークンはGMストレージに置き、スクリプト本文には埋め込まない。
- 入力サイズ、件数、文字列長を検証する。
- 冪等キーで、同じスナップショットの再送を無害化する。
- ログには視聴タイトルを大量に出さない。

視聴履歴は個人情報として扱う。Cloudflareへ置くこと自体が外部保存になるため、送信範囲と保持方針は利用者の明示的な承認を前提にする。

## 9. バックアップと可搬性

D1だけを唯一の置き場にしない。

- 定期的にJSONエクスポートを取る。
- エクスポート先は、operatorの管理する保管先、R2、または利用者が指定する保管先。
- スキーマ変更はマイグレーションとしてGit管理する。
- Workerとスキーマ定義はリポジトリに置き、Cloudflareアカウントを移っても再構築できる形にする。

## 10. 段階導入案

### Phase 0: ローカル検証

- SQLiteでスキーマを作る。
- 最終回候補のサンプルを流し込み、判定キューが作れるか確認する。
- 外部リスト過去記録の抽出サンプルで重複判定を試す。

### Phase 1: 候補だけD1へ

- WorkerとD1を作る。
- ingest clientの最終回候補点検から、最終回候補を送信する。
- operatorが候補キューを読み、全話数と判定を戻す。

### Phase 2: お気に入りスナップショット

- 同期時、または専用メニューで、お気に入り本編全体を送信する。
- 次話出現、配信消失、100%到達を時系列で追えるようにする。

### Phase 3: 外部リスト取り込みとviewer投影

- 外部リストを取り込む。
- viewerへ、版・視聴サイクル単位で投影する。
- 最終回確定作品の登録漏れを自動で出す。

### Phase 4: 視聴記録帳化

- キーワード発見、新シリーズ・無料化の検出。
- 他ソースの取り込み。
- 専用viewerは作らず、閲覧はviewerを継続する。

## 11. DB確定前に決めること

DBだけを確定する場合でも、次は先に決める。

1. Cloudflareアカウント、D1名、Worker名、開発用と本番用を分けるか。
2. ingest clientから送るタイミング。同期時か、専用メニュー実行時か。
3. トークンの発行・保管・失効方法。ingest client側はGMストレージ、operator側は安全な保管場所に置く。
4. viewerのプロパティと、既存外部リストからの初期取り込み範囲。
5. 映画・その他番組まで最初から入れるか、ドラマ中心で始めるか。
6. 説明文スニペットを保存するか、ハッシュと最終回言及の有無だけにするか。
7. バックアップ先と頻度。JSONエクスポートをどこへ、どれくらいの間隔で残すか。
8. 誤登録・重複統合・削除を誰がどう確定するか。原則はoperatorが候補を出し、利用者の判断が必要なものは確認する。

後回しでよいもの:

- 専用viewer
- キーワード発見
- 他ソース連携
- 評価、感想、断片メモの高度な検索

## 12. 推奨する最小構成

まずはPhase 1まで。

- D1に `db_meta`、`schema_migrations`、`works`、`seasons`、`editions`、`episodes`、`providers`、`provider_titles`、`provider_episodes`、`provider_observations`、`final_assessments`、`registrations`、`ingest_runs` を作る。
- 初期スキーマは `schema_name = watchlog-db`、`db_schema_version = 3` とする。
- ingest clientは最終回候補だけを送る。
- operatorが公式URLと既知情報で全話数を確定し、D1へ戻す。
- 閲覧はviewerへ投影し、専用viewerは作らない。
- 次回候補点検では、既知の全話数と判定済み候補を再利用する。

これで、「全話数との照合」を、毎回ゼロからやらずに済むようになる。
