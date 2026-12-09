# watchlog-db

Personal viewing-history database schema and tools

複数の配信サービスに分散する視聴状態、作品・版・エピソード、最終回判定、外部記録先への登録状態を、配信終了後も残る形で管理するためのデータベース設計と初期スキーマです。

## 目的

- サービスに依存しない正典モデル（作品、シーズン、版、エピソード、視聴状態）と、配信元ごとの掲載・観測モデルを分ける
- 全話数を作品ではなく版に付け、放送版・配信版などの違いを扱えるようにする
- 観測した事実と、最終回などの判定を分けて履歴を残す
- 一度確認した全話数や公式URLを再利用し、登録漏れを機械的に検出できるようにする

## 構成

- `docs/design.md` — 公開用の設計書
- `migrations/0001_initial.sql` — SQLite / Cloudflare D1互換の初期スキーマ

想定する構成は、ingest clientなどの取り込みクライアント、operatorクライアント、Cloudflare Worker API、Cloudflare D1、閲覧用のviewer投影です。詳細は設計書を参照してください。

## 現状

現在は設計と初期スキーマの段階です。Cloudflareへのデプロイ、Workerの実装、実データの送信はまだ行っていません。

- `schema_name`: `watchlog-db`
- `db_schema_version`: `3`
- `api_version`: `v1`
- `payload_version`: `1`

## データと秘密情報について

このリポジトリには、視聴データ、個人情報、認証情報、トークン、その他の秘密情報を入れません。スキーマ、設計、ツールだけを置きます。
